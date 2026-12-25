import { contextTokensFromUsage, ESTIMATED_IMAGE_CHARS } from "./session-usage.mjs";
import { projectSkillMessage } from "./skill-display.mjs";

const CURRENT_VERSION = 3;
const PROMPT_MARKER = "[[PIORA_PROMPT_MATERIALS_V1:";

function previewText(text, limit) {
  if (text.startsWith(PROMPT_MARKER)) {
    const end = text.indexOf("]]", PROMPT_MARKER.length);
    if (end > 0 && end <= 128 * 1024) {
      try {
        const marker = JSON.parse(Buffer.from(text.slice(PROMPT_MARKER.length, end), "base64url").toString("utf8"));
        if (typeof marker.message === "string") return marker.message.trim().slice(0, limit) || "[Attached text material]";
      } catch {}
    }
  }
  return text.slice(0, limit);
}

export function userPreview(message, limit) {
  const content = projectSkillMessage(message)?.content;
  if (typeof content === "string") return previewText(content, limit);
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    text += (text ? " " : "") + previewText(block.text, limit - text.length);
    if (text.length >= limit) break;
  }
  return text.slice(0, limit);
}

function timestamp(entry) {
  const value = entry.message?.timestamp;
  const time = Number.isFinite(value) ? value : Date.parse(entry.timestamp);
  return Number.isFinite(time) ? time : null;
}

export function newMetadata() {
  return {
    header: null, name: null, firstMessage: "", activity: 0, messageCount: 0,
    unsupported: false, leafId: null, seq: 0, linear: true, bindingId: null,
    totals: { known: 0, unknown: 0, cost: 0, userMessages: 0, assistantMessages: 0,
      toolCalls: 0, toolResults: 0, totalMessages: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}

function addUsage(totals, usage) {
  if (usage == null) {
    totals.unknown++;
    return;
  }
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    if (Number.isFinite(usage?.[key])) totals.tokens[key] += usage[key];
  }
  const cost = usage?.cost?.total;
  if (Number.isFinite(cost)) { totals.cost += cost; totals.known++; }
  else totals.unknown++;
}

function countStats(totals, entry) {
  if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") addUsage(totals, entry.usage);
  if (entry.type !== "message" || !entry.message) return;
  const { role, content, usage } = entry.message;
  totals.totalMessages++;
  if (role === "user") totals.userMessages++;
  if (role === "assistant") {
    totals.assistantMessages++;
    if (Array.isArray(content)) {
      for (const block of content) if (block?.type === "toolCall") totals.toolCalls++;
    }
    addUsage(totals, usage);
  }
  if (role === "toolResult") {
    totals.toolResults++;
    if (usage !== undefined) addUsage(totals, usage);
  }
}

function isDeletedUser(entry) {
  return entry.type === "custom" && entry.customType === "piora-deleted-message"
    && (entry.data?.deletedUser === true || entry.data?.role === "user" || typeof entry.data?.clientPromptId === "string");
}

function isPromptBinding(entry) {
  if (entry.type !== "custom" || entry.customType !== "piora-system-prompt-binding") return false;
  const binding = entry.data;
  return binding?.version === 1 && Number.isInteger(binding.revision) && binding.revision > 0
    && ["default", "template"].includes(binding.source) && typeof binding.appliedAt === "string"
    && [binding.templateId, binding.templateName, binding.prompt].every(value => value === null || typeof value === "string")
    && (binding.applyMode === undefined || binding.applyMode === "append" || binding.applyMode === "replace");
}

function textChars(content) {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((chars, block) => {
    if (block?.type === "image") return chars + ESTIMATED_IMAGE_CHARS;
    if (block?.type === "toolCall") return chars + (block.toolName ?? block.name ?? "").length + JSON.stringify(block.input ?? block.arguments ?? {}).length;
    return chars + (block?.text?.length ?? block?.thinking?.length ?? 0);
  }, 0);
}

function estimateTokens(entry) {
  let chars = 0;
  if (entry.type === "compaction" || entry.type === "branch_summary") chars = entry.summary?.length ?? 0;
  else if (entry.type === "custom_message") chars = textChars(entry.content);
  else if (entry.type === "message") {
    const message = entry.message;
    chars = message?.role === "bashExecution"
      ? (message.command?.length ?? 0) + (message.output?.length ?? 0) : textChars(message?.content);
  }
  return Math.ceil(chars / 4);
}

function plainHeader(entry) {
  return { type: "session", id: entry.id, version: entry.version,
    timestamp: typeof entry.timestamp === "string" ? entry.timestamp : undefined,
    cwd: typeof entry.cwd === "string" ? entry.cwd : "",
    parentSession: typeof entry.parentSession === "string" ? entry.parentSession : undefined };
}

// Both the database and the memory fallback use this projection. The return
// value contains only fixed-size counters, metadata, IDs and source offsets.
export function appendEntry(meta, entry, byteOffset, byteLength, get, has) {
  if (!meta.header) {
    if (entry.type !== "session" || typeof entry.id !== "string") {
      meta.unsupported = true;
      return null;
    }
    meta.header = plainHeader(entry);
    // Version 2 already uses stable IDs and parent links. Its legacy custom role is normalized on read.
    meta.unsupported ||= entry.version !== 2 && entry.version !== CURRENT_VERSION;
    return null;
  }
  if (entry.type === "session_info") meta.name = typeof entry.name === "string" ? entry.name.trim() || null : null;
  const messageRole = entry.type === "message" && typeof entry.message?.role === "string" ? entry.message.role : null;
  const role = messageRole === "hookMessage" ? "custom" : messageRole;
  const time = timestamp(entry);
  if (entry.type === "message") {
    meta.messageCount++;
    if ((role === "assistant" || role === "user") && time !== null && entry.message.content !== undefined) {
      meta.activity = Math.max(meta.activity, time);
    }
    if (!meta.firstMessage && role === "user") meta.firstMessage = userPreview(entry.message, 240);
  }
  if (meta.unsupported || entry.type === "session" || typeof entry.id !== "string" || has(entry.id)) {
    meta.unsupported = true;
    return null;
  }
  const parent = entry.parentId ? get(entry.parentId) : undefined;
  const depth = (parent?.depth ?? 0) + 1;
  const side = entry.type === "custom_message" && entry.customType === "piora-side-boundary";
  const hiddenResume = entry.type === "custom_message" && entry.customType === "piora-workflow-incomplete-resume";
  const deleted = isDeletedUser(entry);
  const compaction = entry.type === "compaction";
  const branchSummary = entry.type === "branch_summary" && Boolean(entry.summary);
  const visible = !side && !hiddenResume && ((role && role !== "system") || compaction || entry.type === "custom_message" || branchSummary || deleted);
  const previous = side ? null : parent?.is_visible ? parent.entry_id : parent?.prev_visible_entry_id ?? null;
  const estimate = visible && !deleted ? estimateTokens(entry) : 0;
  const node = {
    seq: meta.seq++, entry_id: entry.id, parent_id: typeof entry.parentId === "string" ? entry.parentId : null,
    depth, entry_type: typeof entry.type === "string" ? entry.type : "", role, is_visible: Number(Boolean(visible)),
    is_turn_start: Number(role === "user" || branchSummary || deleted), is_compaction: Number(compaction),
    is_side_boundary: Number(side), is_deleted_user: Number(deleted), side_boundary_depth: side ? depth : parent?.side_boundary_depth ?? 0,
    compaction_entry_id: compaction ? entry.id : parent?.compaction_entry_id ?? null, retained_depth: null,
    first_kept_entry_id: compaction && typeof entry.firstKeptEntryId === "string" ? entry.firstKeptEntryId : null,
    model_provider: parent?.model_provider ?? null, model_id: parent?.model_id ?? null,
    changed_from_provider: null, changed_from_model_id: null, thinking_level: parent?.thinking_level ?? "off",
    prev_visible_entry_id: previous, latest_model_change_entry_id: side ? null : parent?.latest_model_change_entry_id ?? null,
    has_previous_reply: side ? 0 : Number(Boolean(parent?.has_previous_reply || role === "assistant")),
    timestamp_ms: time, byte_offset: byteOffset, byte_length: byteLength,
    user_preview: role === "user" ? userPreview(entry.message, 120).replace(/\s+/g, " ").trim() : null,
    client_prompt_id: null, visible_count: (side ? 0 : parent?.visible_count ?? 0) + Number(Boolean(visible && !deleted)),
    prefix_tokens: (parent?.prefix_tokens ?? 0) + estimate,
    context_tokens: (side ? 0 : parent?.context_tokens ?? 0) + estimate,
    usage_tokens: !side && parent?.usage_tokens != null ? parent.usage_tokens + estimate : null,
    last_usage_entry_id: side ? null : parent?.last_usage_entry_id ?? null,
  };
  if (compaction) {
    let kept = entry.firstKeptEntryId && get(entry.firstKeptEntryId);
    let ancestor = parent;
    while (kept && ancestor && ancestor.depth > kept.depth) ancestor = get(ancestor.parent_id);
    if (ancestor?.entry_id !== kept?.entry_id || (kept && kept.depth <= node.side_boundary_depth)) kept = undefined;
    node.retained_depth = kept?.depth ?? node.depth;
    const previousPrefix = kept?.parent_id ? get(kept.parent_id)?.prefix_tokens ?? 0 : 0;
    node.context_tokens = estimate + (kept ? Math.max(0, (parent?.prefix_tokens ?? 0) - previousPrefix) : 0);
    node.usage_tokens = null;
    node.last_usage_entry_id = null;
  }
  if (entry.type === "model_change") {
    node.model_provider = typeof entry.provider === "string" ? entry.provider : null;
    node.model_id = typeof entry.modelId === "string" ? entry.modelId : null;
    node.changed_from_provider = parent?.model_provider ?? null;
    node.changed_from_model_id = parent?.model_id ?? null;
    if (node.has_previous_reply && previous && node.changed_from_provider && node.changed_from_model_id
      && (node.model_provider !== node.changed_from_provider || node.model_id !== node.changed_from_model_id)) {
      node.latest_model_change_entry_id = node.entry_id;
    }
  } else if (role === "assistant") {
    node.model_provider = typeof entry.message.provider === "string" ? entry.message.provider : null;
    node.model_id = typeof entry.message.model === "string" ? entry.message.model : null;
    const usage = contextTokensFromUsage(entry.message);
    if (usage !== null) {
      node.usage_tokens = usage;
      node.last_usage_entry_id = node.entry_id;
    }
  }
  if (entry.type === "thinking_level_change" && typeof entry.thinkingLevel === "string") node.thinking_level = entry.thinkingLevel;
  if (isPromptBinding(entry)) meta.bindingId = entry.id;
  const promptId = role === "user" ? entry.message.clientPromptId
    : entry.type === "custom" && entry.customType === "piora-deleted-message" ? entry.data?.clientPromptId : undefined;
  if (typeof promptId === "string" && promptId) node.client_prompt_id = promptId;
  if (node.parent_id !== meta.leafId) meta.linear = false;
  meta.leafId = node.entry_id;
  countStats(meta.totals, entry);
  return node;
}
