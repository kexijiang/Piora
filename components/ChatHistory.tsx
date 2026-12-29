"use client";
import { memo, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type Ref, type RefObject } from "react";
import { CompactProcessSummary } from "./CompactProcessSummary";
import { BrowserActivityCard } from "./browser-preview/BrowserActivityCard";
import { applyChatHistoryExpansion, prepareChatHistoryStructure, projectChatHistoryTail } from "@/lib/chat-history-projection";
import { CompactProcessContext, RevealProcessCommandContext } from "./CompactProcessContext";
import { messageFingerprint } from "@/lib/chat-history";
import type { AgentMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { MessageView } from "./MessageView";
import { ComputerStepStateContext } from "./message-view/ComputerStepCard";
import { computerTurnStats } from "@/lib/computer/turn-stats";
import { ComputerTurnSummary } from "./computer/ComputerTurnSummary";
import { createVirtualRowState } from "@/lib/virtual-row-state";
import { TurnFileProvider } from "./message-view/TurnFileContext";
import { indexTurnFiles } from "@/lib/file-preview/turn-files";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { AliIcon } from "./AliIcon";
import { VirtualList, type VirtualListHandle } from "./VirtualList";
import { ChatCommandCard, type ChatCommandCardActions } from "./ChatCommandCard";
import { ModelChangeNotice } from "./ModelChangeNotice";
import { type ModelChangeNotice as ModelChange } from "@/lib/model-change-notices";
import type { TaskTiming } from "@/lib/task-timing";
import type { ChatCommandView } from "@/lib/chat-command-types";
import type { CompletedGoalBadge } from "@/lib/workflow-types";
import { hasTurnToolProgress, type RunInterruptionInfo } from "@/lib/prompt-interruption";

export interface ChatHistoryHandle { revealEntry(id: string): void; cancelNavigation(): void; preserveViewport(): void }
type MessageProps = ComponentProps<typeof MessageView>;
interface Props extends Pick<MessageProps, "modelNames" | "modelList" | "onSelectModel" | "onOpenModels" | "cwd" | "onOpenFile" | "onFork" | "onNavigate" | "onEditContent" | "onEditFailed" | "onRetry" | "onRetryWithoutImages" | "retryDisabled" | "sessionId" | "onOpenAutomation" | "onOpenCommandExecution"> {
  visible?: boolean;
  onBranch?: (entryId: string) => Promise<void>;
  messages: AgentMessage[];
  hasOlderHistory?: boolean;
  leadingAssistantEntryId?: string;
  modelChanges?: ModelChange[];
  compactProcess?: boolean;
  directProcess?: boolean;
  streamingMessage?: AgentMessage | null;
  entryIds: string[];
  busy: boolean;
  streaming: boolean;
  interruptionId?: number | null;
  isNew: boolean;
  forkingEntryId: string | null;
  highlightedEntryId: string | null;
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  pendingScrollToUserRef: RefObject<boolean>;
  scrollContainer: RefObject<HTMLDivElement | null>;
  handleRef: Ref<ChatHistoryHandle>;
  onDeleteMessage?: (message: AgentMessage, entryId?: string) => Promise<void>;
  onInsertIntoMain?: (text: string) => void;
  deleteDisabled?: boolean;
  responseTimings?: Map<number, TaskTiming>;
  operations?: ChatCommandView[];
  commandActions?: ChatCommandCardActions;
  completedGoal?: CompletedGoalBadge | null;
  runInterruption?: RunInterruptionInfo | null;
  onContinueInterrupted?: (interruption: RunInterruptionInfo) => Promise<void>;
}

const NO_MODEL_CHANGES: ModelChange[] = [];
const NO_OPERATIONS: ChatCommandView[] = [];

const HistoryMessage = memo(function HistoryMessage({ originalMessage, allowActions, onBranch, onDeleteMessage, onInsertIntoMain, actionsDisabled, deleteDisabled, ...props }: MessageProps & {
  originalMessage: AgentMessage; allowActions: boolean; onBranch?: Props["onBranch"];
  onDeleteMessage?: Props["onDeleteMessage"]; onInsertIntoMain?: Props["onInsertIntoMain"]; actionsDisabled: boolean; deleteDisabled: boolean;
}) {
  const { t } = useI18n();
  const { entryId, message, intermediate } = props;
  const actions = useMemo(() => <>
    {onBranch && allowActions && entryId && (message.role === "user" || message.role === "assistant" && !intermediate && !message.content.some(block => block.type === "toolCall")) ?
      <button type="button" className="message-delete-button" disabled={actionsDisabled} title={t("i18n.branchFromHereTitle")} onClick={() => { void onBranch(entryId); }}><AliIcon name="fork" size={11} />{t("i18n.branchFromHere")}</button> : null}
    {onInsertIntoMain && allowActions && message.role === "assistant" && !intermediate ?
      <button type="button" className="message-delete-button" title={t("sideChat.insertToMain")} onClick={() => {
        const text = message.content
          .filter((block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text)
          .join("\n")
          .trim();
        if (text) onInsertIntoMain(text);
      }}><AliIcon name="arrowleft" size={11} />{t("sideChat.insertToMain")}</button> : null}
    {allowActions && onDeleteMessage && (entryId || message.role === "user" && message.clientPromptId) ? <DeleteMessageAction message={originalMessage} entryId={entryId} onDelete={onDeleteMessage} disabled={deleteDisabled} /> : null}
  </>, [onBranch, allowActions, entryId, message, intermediate, actionsDisabled, onInsertIntoMain, onDeleteMessage, originalMessage, deleteDisabled, t]);
  return <MessageView {...props} messageActions={actions} originalAssistantContent={
    originalMessage.role === "assistant" && originalMessage !== message ? originalMessage.content : undefined
  } />;
});

function DeleteMessageAction({ message, entryId, onDelete, disabled }: { message: AgentMessage; entryId?: string; onDelete: NonNullable<Props["onDeleteMessage"]>; disabled: boolean }) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  return <span className="message-delete-action" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
    <button type="button" disabled={disabled || deleting} title={disabled ? t("chat.deleteMessageBusy") : t("chat.deleteMessage")}
      onClick={() => { if (disabled || deleting) return; setDeleting(true); setError(""); void onDelete(message, entryId).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setDeleting(false)); }}
      className="message-delete-button">
      <AliIcon name="delete" size={11} />{t(deleting ? "chat.deletingMessage" : "chat.deleteMessage")}
    </button>
    {error ? <span role="alert" style={{ fontSize: "var(--text-xs)", color: "var(--status-failed)" }}>{error}</span> : null}
  </span>;
}

/** One turn projection for saved history and the live tail in both display modes. */
function ChatHistoryContent({ visible: _visible, messages: savedMessages, hasOlderHistory = false, leadingAssistantEntryId, modelChanges = NO_MODEL_CHANGES, compactProcess = true, directProcess = false, streamingMessage, entryIds, busy, streaming, interruptionId, isNew, forkingEntryId, highlightedEntryId, lastUserMsgRef, pendingScrollToUserRef, scrollContainer, handleRef, onBranch, onDeleteMessage, deleteDisabled = false, operations = NO_OPERATIONS, commandActions, responseTimings, completedGoal, runInterruption, onContinueInterrupted, ...messageProps }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Map<string, boolean>>(() => new Map());
  const [inspectCommand, setInspectCommand] = useState<string | null>(null);
  const [computerSteps] = useState(createVirtualRowState);
  const computerStats = useMemo(() => computerTurnStats(savedMessages), [savedMessages]);
  const list = useRef<VirtualListHandle>(null);
  const structure = useMemo(() => prepareChatHistoryStructure(savedMessages, entryIds, compactProcess, directProcess, operations, modelChanges),
    [savedMessages, entryIds, compactProcess, directProcess, operations, modelChanges]);
  const base = useMemo(() => applyChatHistoryExpansion(structure, expanded), [structure, expanded]);
  const turnFiles = useMemo(() => indexTurnFiles(savedMessages, messageProps.cwd), [savedMessages, messageProps.cwd]);
  const { messages, rows, liveRows, entryRows, entryGroups, toolResults, stableKeys } = useMemo(() => projectChatHistoryTail(base, streamingMessage, busy || streaming), [base, streamingMessage, busy, streaming]);
  const activeGroups = useRef<Set<string>>(new Set());
  const interruptedGroups = useRef<Set<string>>(new Set());
  const manualGroups = useRef(new Set<string>());
  const lastInterruptionId = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (interruptionId != null && interruptionId !== lastInterruptionId.current) {
      const latest = liveRows.findLast(row => row.compactProcess) ?? base.rows.findLast(row => row.compactProcess);
      if (latest) interruptedGroups.current.add(latest.key);
      lastInterruptionId.current = interruptionId;
    }
    const next = new Set(liveRows.filter(row => row.compactProcess?.active).map(row => row.key));
    const previous = activeGroups.current;
    activeGroups.current = next;
    const changes = [...new Set([...previous, ...next])].filter(key => previous.has(key) !== next.has(key));
    if (!compactProcess || directProcess || !changes.length) return;
    setExpanded(current => {
      const updated = new Map(current);
      for (const key of changes) {
        if (manualGroups.current.has(key)) continue;
        const row = liveRows.find(candidate => candidate.key === key);
        if (!next.has(key) && (row?.compactProcess?.interrupted || interruptedGroups.current.has(key))) continue;
        updated.set(key, next.has(key));
      }
      return updated;
    });
  }, [base.rows, liveRows, compactProcess, directProcess, interruptionId]);
  const metadata = base.metadata;
  const lastAssistantIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === "assistant") return i;
    }
    return -1;
  }, [messages]);
  // Text-only deltas retain the key array too: VirtualList need not rebuild
  // every offset or prune its height/disclosure caches on every token.
  const tailKeysJson = JSON.stringify(liveRows.map(row => row.key));
  const keys = useMemo(() => [...stableKeys, ...JSON.parse(tailKeysJson) as string[]], [stableKeys, tailKeysJson]);
  const pendingReveal = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = pendingReveal.current ? entryRows.get(pendingReveal.current) : undefined;
    if (key && keys.includes(key) && !key.startsWith("compact-process:")) {
      list.current?.scrollToKey(key);
      pendingReveal.current = null;
    }
  }, [keys, entryRows]);
  useImperativeHandle(handleRef, () => ({
    revealEntry(id) {
      const key = entryRows.get(id);
      const group = entryGroups.get(id);
      if (group) {
        pendingReveal.current = id;
        setExpanded(previous => new Map(previous).set(group, true));
      } else if (key) list.current?.scrollToKey(key);
    },
    cancelNavigation() { pendingReveal.current = null; list.current?.cancelNavigation(); },
    preserveViewport() { pendingReveal.current = null; list.current?.preserveViewport(); },
  }), [entryRows, entryGroups]);
  const toggle = useCallback((key: string, open: boolean) => {
    manualGroups.current.add(key);
    setExpanded(previous => new Map(previous).set(key, open));
  }, []);

  // A session can first mount behind settings (e.g. after extension reload).
  // Subsequent hides are handled by the memo boundary without unmounting rows.
  if (_visible === false) return null;

  // Mount the newly sent prompt before the session hook's layout scroll runs.
  const pendingUserKey = pendingScrollToUserRef.current ? base.userRowKey : undefined;
  const previewKey = liveRows.find(row => row.browserPreview?.active)?.key;
  const pinned = [pendingUserKey, previewKey].filter((key): key is string => !!key);
  // Keep the one active observer mounted even when its row scrolls offscreen
  // behind the read-only dialog. Only the visible surface requests frames.
  // During live output the session owns following so a resize cannot override a reader's position.
  return <ComputerStepStateContext.Provider value={computerSteps}><VirtualList keys={keys} pinnedKeys={pinned} estimate={160} initialTail keepBottomOnContentResize={!busy && !streaming} scrollContainer={scrollContainer} handleRef={list} renderItem={(_key, rowIndex) => {
    const row = rows.get(rowIndex)!;
    const preview = row.browserPreview;
    if (preview) return <BrowserActivityCard sessionId={messageProps.sessionId} row={preview} onSteps={() => {
      toggle(preview.groupKey, true);
      requestAnimationFrame(() => list.current?.scrollToKey(preview.firstStepKey));
    }} />;
    if (row.modelChange) return <ModelChangeNotice notice={row.modelChange} modelNames={messageProps.modelNames} modelList={messageProps.modelList} />;
    if (row.operation) return commandActions ? <ChatCommandCard record={row.operation} actions={commandActions} /> : null;
    if (row.compactProcess) return <CompactProcessSummary group={row.compactProcess} groupKey={row.key}
      onToggle={() => { setInspectCommand(null); toggle(row.key, !row.compactProcess!.expanded); }}
      onInspectCommand={(id) => {
        setInspectCommand(id);
        toggle(row.key, true);
      }} />;
    const index = row.index;
    const message = row.message!;
    const showTimestamp = row.showTimestamp ?? (metadata.showTimestamps.has(index) && !(streaming && index === messages.length - 1));
    return <CompactProcessContext.Provider value={true}><RevealProcessCommandContext.Provider value={inspectCommand}><div className={`chat-message-shell${row.secondary ? " compact-process-detail" : ""}${highlightedEntryId === entryIds[index] ? " is-search-target" : ""}`} data-chat-entry-id={entryIds[index]} data-chat-user-index={metadata.userIndices.get(index)}
      data-process-group-key={row.processGroupKey || undefined}
      data-process-join-before={Boolean(row.processGroupKey && rows.get(rowIndex - 1)?.processGroupKey === row.processGroupKey) || undefined}
      data-process-join-after={Boolean(row.processGroupKey && rows.get(rowIndex + 1)?.processGroupKey === row.processGroupKey) || undefined}
      onClickCapture={(event) => {
        if (row.processGroupKey && (event.target as HTMLElement).closest("button, a, input, textarea")) {
          toggle(row.processGroupKey, true);
        }
      }}
      ref={index === metadata.lastUser ? (element) => { lastUserMsgRef.current = element; if (element && pendingScrollToUserRef.current) list.current?.cancelNavigation(); } : undefined}>
      <RenderErrorBoundary resetKey={messageFingerprint(message, entryIds[index])} fallbackLabel={t("chat.messageRenderFailed")} errorTitle={t("chat.messageRenderError")}>
        <TurnFileProvider files={turnFiles.get(index)} entryId={entryIds[index]}>
        <HistoryMessage {...messageProps} message={message} intermediate={row.intermediate} isStreaming={row.isStreaming} toolRunActive={(busy || streaming) && index >= base.start} toolResults={toolResults} entryId={entryIds[index]}
          retryPrompt={metadata.retryPrompts.get(index)} retryDisabled={messageProps.retryDisabled || busy || streaming}
          originalMessage={messages[index]} allowActions={row.attachRef !== false} onBranch={onBranch} onDeleteMessage={onDeleteMessage}
          actionsDisabled={busy || streaming || isNew || Boolean(forkingEntryId)} deleteDisabled={deleteDisabled || busy || streaming}
          onFork={busy || isNew || index === 0 && message.role === "user" && !hasOlderHistory ? undefined : messageProps.onFork}
          onNavigate={busy ? undefined : messageProps.onNavigate}
          forking={forkingEntryId === entryIds[index]}
          prevAssistantEntryId={!busy && message.role === "user"
            ? index === 0 ? leadingAssistantEntryId : messages[index - 1]?.role === "assistant" ? entryIds[index - 1] : undefined
            : undefined}
          showTimestamp={showTimestamp} prevTimestamp={messages[index - 1]?.timestamp}
          taskTiming={responseTimings?.get(index)}
          completedGoal={completedGoal && !busy && !streaming && index === lastAssistantIndex && !row.intermediate ? completedGoal : null}
          isLastMessage={!busy && !streaming && index === messages.length - 1}
          hasToolProgress={!busy && !streaming && index === lastAssistantIndex ? hasTurnToolProgress(messages, index) : false}
          runInterruption={!busy && !streaming && index === lastAssistantIndex && !row.intermediate ? runInterruption : null}
          onContinueInterrupted={busy || streaming ? undefined : onContinueInterrupted} />
        </TurnFileProvider>
        {!row.intermediate && computerStats.has(index) && <ComputerTurnSummary stats={computerStats.get(index)} />}
      </RenderErrorBoundary>
    </div></RevealProcessCommandContext.Provider></CompactProcessContext.Provider>;
  }} /></ComputerStepStateContext.Provider>;
}

// Freeze only the presentation. The owning session hook keeps receiving SSE,
// reconciling completion and persisting recovery receipts while settings is open.
// Retaining this subtree also retains virtual heights and disclosure state.
export const ChatHistory = memo(ChatHistoryContent, (previous, next) =>
  next.visible === false || Object.keys(next).length === Object.keys(previous).length
    && (Object.keys(next) as Array<keyof Props>).every(key => Object.is(previous[key], next[key])));
