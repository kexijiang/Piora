import type { AssistantMessage, AssistantContentBlock, ImageContent, ToolResultMessage } from "./types";
import { toolResultImages } from "./message-images";
import { startsChatTurn, type ChatHistoryRow } from "./chat-history";
import { isEmptyThinkingBlock, hasAssistantNotice } from "./message-display";
import { isRpmLimit } from "./rpc/rpm-limit";
import { isCommandToolName, toolResultText } from "./command-execution";
import { toolActivityKind, type ToolActivityKind } from "./tool-activity";
import { browserWaitPurpose } from "./browser-wait-policy";
import { isSubagentTool } from "./subagent-types";
import type { ChatMessages } from "./chat-segments";

export interface ProcessStep {
  key: string;
  block: AssistantContentBlock;
  status: "running" | "done" | "unknown" | "error";
  output?: string;
}

/** A display anchor only. Live page access always comes from the active runtime. */
export interface BrowserPreviewRow {
  toolCallId: string;
  active: boolean;
  steps: number;
  failed: boolean;
  incomplete: boolean;
  groupKey: string;
  firstStepKey: string;
}

function recordedBrowserStep(result?: ToolResultMessage) {
  if (!result || result.isStreaming || (result.toolName && result.toolName !== "browser")) return false;
  const marker = (result.details as { browserPreview?: { v?: unknown; action?: unknown } } | undefined)?.browserPreview;
  return marker?.v === 1 && typeof marker.action === "string" && marker.action !== "wait_for_user"
    && /^[a-z_]{1,32}$/.test(marker.action);
}

export interface CompactProcessGroup {
  active: boolean;
  expanded: boolean;
  count: number;
  startedAt?: number;
  endedAt?: number;
  attention: boolean;
  errorCount: number;
  interrupted?: boolean;
  preview: ProcessStep[];
  images?: ImageContent[];
  activities: Partial<Record<"read" | "search" | "command" | "edit" | "thinking" | "other", number>>;
}

/** A short, plain-text tail. The full log stays available in the command viewer. */
export function commandPreviewTail(output: string): string {
  return output.slice(-6000)
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
    .replace(/\r(?!\n)/g, "\n").trimEnd().split("\n").slice(-3)
    .map((line) => line.length > 240 ? `${line.slice(0, 240)}…` : line).join("\n");
}

function needsAttention(block: AssistantContentBlock, result: ToolResultMessage | undefined, active: boolean): boolean {
  if (block.type !== "toolCall") return false;
  if (!active && (!result || result.isStreaming)) return true;
  // Keep human browser steps visible while the surrounding process is folded.
  return block.toolName === "browser" && block.input?.action === "wait_for_user"
    && browserWaitPurpose(String(block.input.reason ?? ""), block.input.purpose) !== "login"
    && (!result || result.isStreaming === true || (result.details as { status?: string } | undefined)?.status === "unsupported");
}

interface HistoryRange { start: number; end: number; results: Pick<ReadonlyMap<string, ToolResultMessage>, "get">; prefixToolCalls?: ReadonlySet<string> }
interface PreparedTurn {
  key: string;
  rows: ChatHistoryRow[];
  group: Omit<CompactProcessGroup, "expanded">;
  forcedOpen: boolean;
  defaultOpen: boolean;
}

export function prepareCompactChatHistoryRows(
  messages: ChatMessages, entryIds: string[], busy: boolean,
  streamingIndex = -1, compact = false, direct = false, range?: HistoryRange,
) {
  const turns: PreparedTurn[] = [];
  const entryGroups = new Map<string, string>();
  const completeResults = new Map<string, ToolResultMessage>();
  const results = range?.results ?? completeResults;
  if (!range) for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "toolResult") completeResults.set(message.toolCallId, message);
  }
  const limit = range?.end ?? messages.length;
  const seenCalls = new Set<string>();
  // A queued recovery copy can follow the live turn without replacing it.
  let browserTurn = -1;
  if (busy) {
    browserTurn = range?.start ?? 0;
    for (let i = limit - 1; i > browserTurn; i--) {
      const message = messages[i];
      if (startsChatTurn(message) && !(message.role === "user" && message.sendUnconfirmed)) {
        browserTurn = i;
        break;
      }
    }
  }
  for (let start = range?.start ?? 0; start < limit;) {
    let end = start + 1;
    // Compaction and custom status cards can occur within one user turn.
    while (end < limit && !startsChatTurn(messages[end])) end++;
    const active = busy && end === messages.length;
    const anchor = messages[start];
    const key = `compact-process:${entryIds[start] || (anchor.role === "user" ? anchor.clientPromptId : undefined) || start}`;
    const turnRows: ChatHistoryRow[] = [];
    let lastAssistant = -1;
    let interrupted = false;
    let startedAt: number | undefined, endedAt: number | undefined;
    for (let index = start; index < end; index++) {
      const message = messages[index];
      if (message.role === "assistant") {
        lastAssistant = index;
        interrupted ||= message.stopReason === "aborted";
      }
      if (typeof message.timestamp === "number" && Number.isFinite(message.timestamp)) {
        startedAt ??= message.timestamp;
        endedAt = message.timestamp;
      }
    }
    const steps: ProcessStep[] = [];
    const images: ImageContent[] = [];
    const activities: CompactProcessGroup["activities"] = {};
    let unresolved = false;
    let nonCommandError = false;
    let browser: BrowserPreviewRow | undefined;
    let browserAnchor = -1;
    let browserIndex = -1;
    let firstLimit = -1;
    const browserLive = start === browserTurn;
    for (let i = start; i < end; i++) {
      const message = messages[i];
      if (message.role === "toolResult" && (seenCalls.has(message.toolCallId)
        || range?.prefixToolCalls?.has(message.toolCallId) || !toolResultImages(message).length)) continue;
      const rowKey = `message:${entryIds[i] || (message.role === "user" ? message.clientPromptId : undefined) || i}`;
      if (message.role !== "assistant") {
        turnRows.push({ key: rowKey, index: i, message });
        continue;
      }
      const content = Array.isArray(message.content) ? message.content : [];
      if (message.stopReason === "error" && isRpmLimit(message.errorMessage)
        && !content.length && !message.deferredContent && !message.deferredAssistantBlocks) {
        if (firstLimit < 0) firstLimit = i;
        const next = i + 1 < end ? messages[i + 1] : undefined;
        if (next?.role === "assistant" && next.stopReason === "error" && isRpmLimit(next.errorMessage)
          && next.provider === message.provider && next.model === message.model
          && !next.content?.length && !next.deferredContent && !next.deferredAssistantBlocks) continue;
        // While backing off, the composer shows the countdown instead of a retry button.
        if (!active || i !== lastAssistant) {
          turnRows.push({ key: rowKey, index: i, groupedEntryIds: entryIds.slice(firstLimit, i),
            message: { ...message, rpmCount: i - firstLimit + 1 } });
          unresolved ||= i === lastAssistant;
        }
        firstLimit = -1;
        continue;
      }
      unresolved ||= i !== streamingIndex && hasAssistantNotice(message);
      const progressText = compact && (i !== lastAssistant || content.some(block => block.type === "toolCall"));
      const segments: Array<{ offset: number; process: boolean; activity?: ToolActivityKind | "browser"; blocks: AssistantContentBlock[] }> = [];
      for (const [b, original] of content.entries()) {
        if (original.type === "toolCall") seenCalls.add(original.toolCallId);
        if (Boolean(isEmptyThinkingBlock(original, { isStreaming: i === streamingIndex }))) continue;
        // Splitting rows must not change deferred lookup or disclosure identities.
        const block = original.type === "thinking" ? { ...original, deferredBlockIndex: original.deferredBlockIndex ?? b } : original;
        const standaloneTool = block.type === "toolCall" && (
          isSubagentTool(block.toolName)
          || block.toolName === "piora_submit_plan"
          || block.toolName === "piora_request_user_input"
        );
        const process = block.type === "thinking" || (block.type === "toolCall" && !standaloneTool) || (progressText && block.type === "text");
        // Browser steps need their own row boundary even beside other tools
        // that share the generic "other" activity kind.
        const activity = block.type !== "toolCall" ? undefined
          : block.toolName === "browser" && block.input?.action !== "wait_for_user" ? "browser" : toolActivityKind(block.toolName);
        const previous = segments.at(-1);
        if (previous?.process === process && previous.activity === activity) previous.blocks.push(block);
        else segments.push({ offset: b, process, activity, blocks: [block] });
        if (process) {
          const result = block.type === "toolCall" ? results.get(block.toolCallId) : undefined;
          // Desktop captures belong to their individual disclosure and can
          // contain private screen data. Never inline them into a folded turn.
          if (result && block.type === "toolCall" && block.toolName !== "computer_control") images.push(...toolResultImages(result));
          const command = block.type === "toolCall" && isCommandToolName(block.toolName);
          unresolved ||= needsAttention(block, result, active);
          nonCommandError ||= !command && result?.isError === true;
          const status = block.type === "toolCall" ? result?.isError ? "error" : result && !result.isStreaming ? "done" : active ? "running" : "unknown"
            : i === streamingIndex && b === content.length - 1 ? "running" : "done";
          steps.push({ key: `${rowKey}:${b}`, block, status,
            output: command && result?.isStreaming ? commandPreviewTail(toolResultText(result)) : undefined });
          const kind = block.type === "thinking" ? "thinking" : block.type !== "toolCall" ? "other"
            : command ? "command" : block.toolName === "read" ? "read"
              : ["grep", "find", "ls"].includes(block.toolName) ? "search" : ["edit", "write"].includes(block.toolName) ? "edit" : "other";
          activities[kind] = (activities[kind] ?? 0) + 1;
        }
      }
      if (!segments.length && hasAssistantNotice(message)) turnRows.push({ key: rowKey, index: i, message });
      for (const [s, segment] of segments.entries()) {
        const last = s === segments.length - 1;
        if (segment.activity === "browser" && i !== streamingIndex) {
          for (const block of segment.blocks) {
            if (block.type !== "toolCall" || !block.toolCallId) continue;
            const result = results.get(block.toolCallId);
            const recorded = recordedBrowserStep(result);
            const pending = !result || result.isStreaming === true;
            if (recorded || (pending && browserLive)) {
              // Follow the latest browser segment, but keep the first call for
              // runtime membership and "View steps" throughout the turn.
              browserAnchor = turnRows.length + 1;
              browserIndex = i;
              browser ??= { toolCallId: block.toolCallId, active: browserLive, steps: 0, failed: false, incomplete: false,
                groupKey: key, firstStepKey: `${rowKey}:${segment.offset}` };
            }
            if (browser) {
              if (recorded) browser.steps++;
              browser.failed ||= result?.isError === true;
              browser.incomplete ||= pending;
            }
          }
        }
        turnRows.push({ key: `${rowKey}:${segment.offset}`, index: i, secondary: segment.process,
          processGroupKey: segment.process ? key : undefined, attachRef: last,
          intermediate: !last || segment.process, isStreaming: i === streamingIndex && last,
          message: { ...message, content: segment.blocks, ...(!last ? { usage: undefined, stopReason: undefined, errorMessage: undefined, deferredContent: message.deferredAssistantBlocks ? message.deferredContent : undefined } : {}) } as AssistantMessage });
        if (segment.process && entryIds[i] && !direct) entryGroups.set(entryIds[i], key);
      }
    }
    if (browser) {
      const turnId = (anchor.role === "user" && anchor.clientPromptId) || entryIds[start] || browser.toolCallId;
      browser.incomplete ||= interrupted;
      turnRows.splice(browserAnchor, 0, { key: `browser-preview:${turnId}`, index: browserIndex, browserPreview: browser });
    }
    // The final answer stays outside the turn's single process disclosure.
    const errorCount = steps.filter(step => step.status === "error").length;
    const attention = unresolved || errorCount > 0;
    turns.push({
      key, rows: turnRows,
      forcedOpen: direct || (!interrupted && ((active && nonCommandError) || (unresolved && (active || !compact)))),
      defaultOpen: interrupted || (compact ? active : end === messages.length),
      group: { active, count: steps.length, attention, errorCount, activities,
        ...(images.length ? { images } : {}),
        ...(interrupted ? { interrupted: true } : {}),
        startedAt, endedAt: active ? undefined : endedAt, preview: steps.slice(-3) },
    });
    start = end;
  }
  return { turns, entryGroups, direct };
}

export function materializeCompactChatHistoryRows(
  prepared: ReturnType<typeof prepareCompactChatHistoryRows>, entryIds: string[], choices: ReadonlyMap<string, boolean>,
) {
  const rows: ChatHistoryRow[] = [];
  const entryRows = new Map<string, string>();
  for (const turn of prepared.turns) {
    const { key } = turn;
    const open = turn.forcedOpen || (choices.get(key) ?? turn.defaultOpen);
    let headingAdded = false;
    for (const row of turn.rows) {
      // The preview must not replace the message anchor or join a disclosure.
      if (row.browserPreview) { rows.push(row); continue; }
      if (row.secondary && !headingAdded && !prepared.direct) {
        rows.push({ key, index: row.index - 0.1, compactProcess: { ...turn.group, expanded: open } });
        headingAdded = true;
      }
      const id = entryIds[row.index];
      for (const groupedId of row.groupedEntryIds ?? []) if (groupedId) entryRows.set(groupedId, row.key);
      if (id && (!entryRows.has(id) || entryRows.get(id) === key)) entryRows.set(id, row.secondary && !open ? key : row.key);
      if (!row.secondary || open) rows.push(row);
    }
  }
  return { rows, entryRows, entryGroups: prepared.entryGroups };
}

export function buildCompactChatHistoryRows(
  messages: ChatMessages, entryIds: string[], busy: boolean, choices: ReadonlyMap<string, boolean>,
  streamingIndex = -1, compact = false, direct = false, range?: HistoryRange,
) {
  return materializeCompactChatHistoryRows(
    prepareCompactChatHistoryRows(messages, entryIds, busy, streamingIndex, compact, direct, range), entryIds, choices,
  );
}
