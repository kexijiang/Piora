import { assistantThinkingFields, normalizeAssistantContent } from "./assistant-content.mjs";
import { projectSkillMessage } from "./skill-display.mjs";

const TOOL_LIMIT = 4 * 1024;
const ENTRY_LIMIT = 32 * 1024;
const SUMMARY_LIMIT = 1500;
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value) ?? "");
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function isHistoryImageMime(mime) {
  return typeof mime === "string" && /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(mime);
}

export function rawHistoryImage(block) {
  if (block?.type !== "image") return null;
  if (typeof block.data === "string" && block.data) return { data: block.data, mimeType: block.mimeType ?? "image/png" };
  if (block.source?.type === "base64" && typeof block.source.data === "string" && block.source.data) {
    return { data: block.source.data, mimeType: block.source.media_type ?? "image/png" };
  }
  const url = block.source?.type === "url" && block.source.url;
  if (typeof url === "string") {
    const header = /^data:(image\/[a-z0-9+-]+);base64,/i.exec(url);
    if (header && isHistoryImageMime(header[1]) && url.length > header[0].length) {
      return { mimeType: header[1].toLowerCase(), data: url.slice(header[0].length) };
    }
  }
  return null;
}

// Paged chat and the full history reader use different media URLs. In both,
// duplicate formats in one tool result must refer to the first original block.
export function historyImageResolver(message) {
  const isImage = block => block?.type === "image";
  const content = message.content;
  const seen = message.role === "toolResult" && content.length > 1
    && content.findIndex(isImage) !== content.findLastIndex(isImage) ? new Map() : undefined;
  return (block, index) => {
    const image = rawHistoryImage(block);
    if (!image) return null;
    if (seen) {
      const key = image.mimeType + ":" + image.data;
      if (seen.has(key)) index = seen.get(key);
      else seen.set(key, index);
    }
    return { ...image, index };
  };
}

function clip(value, length, tail = false) {
  // Bound the work by the preview size and exclude partial UTF-16 pairs at
  // the outer edge before deciding which UTF-8 bytes fit.
  let boundary = tail ? Math.max(0, value.length - length) : Math.min(length, value.length);
  const left = value.charCodeAt(boundary - 1);
  const right = value.charCodeAt(boundary);
  if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) boundary += tail ? 1 : -1;
  const candidate = tail ? value.slice(boundary) : value.slice(0, boundary);
  const bytes = Buffer.from(candidate);
  if (bytes.length <= length) return candidate;
  let end = tail ? bytes.length - length : length;
  while ((bytes[end] & 0xc0) === 0x80) end += tail ? 1 : -1;
  return (tail ? bytes.subarray(end) : bytes.subarray(0, end)).toString("utf8");
}

function preview(value) {
  return clip(value, SUMMARY_LIMIT) + "\n…\n" + clip(value, SUMMARY_LIMIT, true);
}

function projectImage(image, entryId, options) {
  const blockUrl = "/api/sessions/" + encodeURIComponent(options.sessionId) + "/entries/" + encodeURIComponent(entryId)
    + "/media?block=" + image.index + "&v=" + encodeURIComponent(options.revision);
  const padding = image.data.endsWith("==") ? 2 : image.data.endsWith("=") ? 1 : 0;
  return {
    type: "image", source: { type: "url", url: blockUrl }, deferredImage: true, mimeType: image.mimeType,
    bytes: Math.max(0, Math.floor(image.data.length * 3 / 4) - padding),
  };
}

const TOOL_PREVIEW_FIELDS = new Set(["path", "file_path", "filePath", "cwd", "workdir", "name", "command", "action", "purpose", "reason",
  "query", "pattern", "url", "description", "title", "line", "offset", "limit", "timeout", "id", "agent", "target", "sessionId"]);

function deferredInput(block, entryId, force = false) {
  const input = block.input ?? block.arguments;
  if (!isRecord(input)) return block;
  const bytes = jsonBytes(input);
  if (!force && bytes <= TOOL_LIMIT || block.deferredInput) return block;
  const summary = {};
  for (const [key, value] of Object.entries(input)) {
    if (TOOL_PREVIEW_FIELDS.has(key) && typeof value === "string") summary[key] = clip(value, key === "command" ? 500 : 1024);
    else if (TOOL_PREVIEW_FIELDS.has(key) && (typeof value === "number" || typeof value === "boolean")) summary[key] = value;
    else if (["content", "oldText", "newText", "old_text", "new_text"].includes(key) && typeof value === "string") summary[key] = clip(value, 240);
  }
  const { id, name, toolCallId, toolName } = block;
  if ((toolName ?? name) === "piora_request_user_input" && Array.isArray(input.questions)) {
    summary.questionCount = input.questions.filter(item => typeof item?.question === "string" && item.question.length > 0).length;
  }
  return { type: "toolCall", id, name, toolCallId, toolName, input: summary,
    deferredInput: true, deferredByteLength: bytes, deferredEntryId: entryId };
}

function patchSummary(details) {
  const patch = [details?.patch, details?.diff].find(value => typeof value === "string" && /^--- .+\r?\n\+\+\+ /m.test(value));
  if (!patch) return undefined;
  let added = 0;
  let removed = 0;
  for (const line of patch.matchAll(/^(?:\+(?!\+\+)|-(?!--))/gm)) {
    if (line[0] === "+") added++;
    else removed++;
  }
  return { added, removed };
}

function browserMarker(details, toolName) {
  const marker = details?.browserPreview;
  return toolName === "browser" && marker?.v === 1 && typeof marker.action === "string" && /^[a-z_]{1,32}$/.test(marker.action)
    ? { browserPreview: { v: 1, action: marker.action } } : undefined;
}

function toolDetails(details, output, toolName) {
  const summary = browserMarker(details, toolName) ?? {};
  if (isRecord(details)) {
    let budget = 4 * 1024;
    for (const [key, value] of Object.entries(details)) {
      if (key === "patch" || key === "diff" || (key === "browserPreview" && toolName === "browser")) continue;
      const cost = jsonBytes(value) + key.length + 8;
      if (cost <= budget && cost <= 1024) {
        Object.defineProperty(summary, key, { value, enumerable: true, configurable: true, writable: true });
        budget -= cost;
      }
    }
  }
  if (toolName === "piora_submit_plan" && details?.workflow?.current) {
    const { id, version, planEditedByUser } = details.workflow.current;
    summary.workflow = { current: {
      id: typeof id === "string" ? clip(id, 128) : undefined,
      version: typeof version === "number" ? version : undefined,
      planEditedByUser: typeof planEditedByUser === "boolean" ? planEditedByUser : undefined,
    } };
  }
  const stats = patchSummary(details);
  if (stats) summary.deferredPatch = stats;
  if (typeof summary.exitCode !== "number") {
    const last = Array.from(output.matchAll(/Command exited with code\s+(-?\d+)/gi)).at(-1)?.[1];
    if (last !== undefined && Number.isSafeInteger(Number(last))) summary.exitCode = Number(last);
  }
  if (/Command timed out after|\btimed out\b/i.test(output)) summary.outputTimedOut = true;
  if (/Command aborted|Operation aborted|\bcancelled\b/i.test(output)) summary.outputCancelled = true;
  if (/^\s*(?:BUILD SUCCESSFUL(?:\s+in\s+[^\r\n]+)?|(?:All\s+)?Tests? passed(?:[.:\s][^\r\n]*)?)\s*$/im.test(output)) summary.successOutput = true;
  if (/\[Showing (?:lines|last) .+Full output:/i.test(output)) summary.outputTruncated = true;
  return summary;
}

function deferredToolResult(entry, message) {
  const text = message.content?.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n") ?? "";
  const bytes = Buffer.byteLength(text);
  const detailBytes = jsonBytes(message.details);
  if (bytes <= TOOL_LIMIT && detailBytes <= TOOL_LIMIT) return message;
  const content = bytes > TOOL_LIMIT ? [{ type: "text", text: preview(text) }, ...message.content.filter(block => block.type !== "text")] : message.content;
  return { ...message, content, details: toolDetails(message.details, text, message.toolName),
    deferredPayload: true, deferredByteLength: bytes + detailBytes, deferredEntryId: entry.id };
}

function shortContent(message) {
  if (typeof message.content === "string") {
    return message.role === "user" ? clip(message.content, SUMMARY_LIMIT) : preview(message.content);
  }
  if (!Array.isArray(message.content)) return [];
  return message.content.slice(0, 8).map(block => {
    if (block?.type === "text") return { type: "text", text: clip(typeof block.text === "string" ? block.text : "", 250) };
    if (block?.type === "image" && block.deferredImage) return block;
    return null;
  }).filter(Boolean);
}

function shortenedAssistant(message, envelope, entryId) {
  // Keep the assistant's block order so activity groups and point reads still
  // address the original calls and thinking. Text expands in its own row.
  const content = message.content.map((block, index) => {
    if (block?.type !== "text" || typeof block.text !== "string") return block;
    const text = clip(block.text, 1024);
    return text === block.text ? block : { type: "text", text, deferredTextIndex: index };
  });
  const projection = { ...envelope, content, deferredAssistantBlocks: true };
  if (jsonBytes(projection) <= ENTRY_LIMIT) return projection;
  projection.content = content.map(block => block?.type === "toolCall" ? deferredInput(block, entryId, true) : block);
  if (jsonBytes(projection) <= ENTRY_LIMIT) return projection;

  // If the block roster itself exceeds the entry budget, keep a single
  // unsplit disclosure. Opening it displays the full assistant exactly once.
  const text = content.find(block => block?.type === "text" && block.text)?.text ?? "";
  return { ...envelope, content: [{ type: "text", text }] };
}

export function projectHistoryPayload(entry, options) {
  if (!options?.deferPayloads && !options?.deferMedia) return entry;
  if (entry.type === "compaction" || entry.type === "branch_summary") {
    const bytes = Buffer.byteLength(entry.summary ?? "");
    return options.deferPayloads && bytes > ENTRY_LIMIT ? {
      ...entry, summary: preview(entry.summary), deferredContent: true, deferredByteLength: bytes, deferredEntryId: entry.id,
    } : entry;
  }
  if (entry.type !== "message" && entry.type !== "custom_message") return entry;
  const from = entry.type === "message" ? projectSkillMessage(entry.message) : entry;
  if (!from) return entry;
  let message = from;
  if (Array.isArray(from.content)) {
    const resolveImage = options.deferMedia && historyImageResolver(from);
    message = { ...from, content: from.content.map((block, index) => {
      if (block?.type === "image" && resolveImage) {
        const image = resolveImage(block, index);
        return image ? projectImage(image, entry.id, options) : block;
      }
      if (block?.type === "toolCall" && options.deferPayloads) return deferredInput(block, entry.id);
      return block;
    }) };
  }
  if (from.role === "assistant" && options.deferPayloads) {
    const content = normalizeAssistantContent(message);
    message = {
      ...message, content: options.deferThinking ? content.map((block, index) =>
        block.type === "thinking" && block.thinking.trim()
          ? { type: "thinking", thinking: "", deferred: true, deferredBlockIndex: index }
          : block) : content,
    };
    for (const field of assistantThinkingFields) delete message[field];
  }
  if (message.role === "toolResult" && options.deferPayloads && Array.isArray(message.content)) message = deferredToolResult(entry, message);
  if (options.deferPayloads) {
    const bytes = jsonBytes(message);
    if (bytes > ENTRY_LIMIT && entry.type === "custom_message") {
      return { type: entry.type, id: entry.id, parentId: entry.parentId, timestamp: entry.timestamp, customType: entry.customType,
        display: entry.display, content: shortContent(message), deferredContent: true, deferredByteLength: bytes, deferredEntryId: entry.id };
    }
    if (bytes > ENTRY_LIMIT) {
      const projected = message;
      const { role, timestamp, provider, model, usage, stopReason, clientPromptId, toolName, toolCallId, isError, exitCode, cancelled, excludeFromContext } = message;
      message = { role, timestamp, provider, model, usage, stopReason, clientPromptId, toolName, toolCallId, isError, exitCode, cancelled,
        excludeFromContext, deferredContent: true, deferredByteLength: bytes, deferredEntryId: entry.id };
      if (typeof from.errorMessage === "string") message.errorMessage = clip(from.errorMessage, SUMMARY_LIMIT);
      if (role === "toolResult" && toolName === "browser") message.details = browserMarker(projected.details, toolName);
      if (role === "bashExecution") {
        message.command = clip(from.command ?? "", 500);
        message.output = preview(from.output ?? "");
      } else if (role === "assistant" && Array.isArray(projected.content)) {
        message = shortenedAssistant(projected, message, entry.id);
      } else message.content = shortContent(projected);
    }
  }
  return entry.type === "message" ? { ...entry, message } : message;
}
