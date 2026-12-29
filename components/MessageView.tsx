"use client";

import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { ModelCatalogEntry } from "@/lib/model-catalog-client";
import type { CommandExecutionData } from "@/lib/command-execution";
import type { CompletedGoalBadge } from "@/lib/workflow-types";
import { WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE } from "@/lib/workflow/goal-continuation";
import { GoalAchievedBadge } from "./workflow/GoalAchievedBadge";
import {
  getAssistantErrorMessage,
  isAssistantAborted,
  isEmptyThinkingBlock,
} from "@/lib/message-display";
import { modelTimeoutDisplay } from "@/lib/model-timeout-display";
import { processTimeRange } from "@/lib/process-duration";
import { summarizeProviderError } from "@/lib/provider-payload";
import { reportedModelId } from "@/lib/model-change-notices";
import { formatStatusDuration } from "@/lib/status-duration";
import { isSubagentTool, hasSubagentProjection, projectSubagentDetail, type SubagentDetail } from "@/lib/subagent-types";
import { taskElapsedMs, type TaskTiming } from "@/lib/task-timing";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  BashExecutionMessage,
  CustomMessage,
  TextContent,
  ThinkingContent,
  ToolCallContent,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";
import { AliIcon } from "./AliIcon";
import { ChatContentContextMenu } from "./ChatContentContextMenu";
import { ReplyFiles } from "./message-view/ReplyFiles";
import type { OpenFileReference } from "@/lib/file-references";
import { LazyMarkdownBody as MarkdownBody } from "./LazyMarkdownBody";
import { ProcessStack } from "./ProcessStack";
import { SubagentTaskCard } from "./SubagentTaskCard";
import { CollaborationGroup, isNamedAssignment } from "./identities/CollaborationGroup";
import { SubagentCompletionCard } from "./subagents/SubagentCompletionCard";
import { BashExecutionView, CompactionMessageView, CustomMessageView } from "./message-view/CustomMessageViews";
import {
  formatTime,
  getMessageText,
  haveSameRelevantToolResults,
  HistoryModeContext,
  HistoryVersionContext,
  ToolRunActiveContext,
} from "./message-view/shared";
import { ThinkingBlock } from "./message-view/ThinkingBlock";
import { ToolCallBlock } from "./message-view/ToolCallBlock";
import { ComputerStepCard } from "./message-view/ComputerStepCard";
import { ToolResultImages } from "./message-view/ToolResultImages";
import { BackgroundCompletion } from "./message-view/BackgroundCompletion";
import { BACKGROUND_COMPLETION_TYPE } from "@/lib/background-tasks/completion-display";
import { toolResultImages } from "@/lib/message-images";
import { UserMessageView } from "./message-view/UserMessageView";
import { DeferredEntryContent } from "./message-view/DeferredEntryContent";
import { InterruptionNotice } from "./message-view/InterruptionNotice";
import { deriveAssistantInterruption, type RunInterruptionInfo } from "@/lib/prompt-interruption";
import type { ModelSettingsFocusTarget } from "@/lib/model-image-error";

export { getAutomationToolCardDetails } from "./message-view/shared";

const AutomationCard = dynamic(
  () => import("./AutomationPanel").then((module) => module.AutomationCard),
  { ssr: false },
);

interface Props {
  mode?: "chat" | "history";
  historyVersion?: string;
  messageActions?: ReactNode;
  message: AgentMessage;
  originalAssistantContent?: AssistantContentBlock[];
  isStreaming?: boolean;
  toolRunActive?: boolean;
  intermediate?: boolean;
  toolResults?: Pick<ReadonlyMap<string, ToolResultMessage>, "get">;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: OpenFileReference;
  entryId?: string;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => Promise<boolean>;
  prevAssistantEntryId?: string;
  onEditContent?: (content: string, images?: import("@/lib/image-attachments").Base64ImageAttachment[]) => void;
  onEditFailed?: (message: UserMessage) => Promise<void>;
  onRetry?: (message: UserMessage, entryId?: string) => Promise<void>;
  onRetryWithoutImages?: (message: UserMessage, entryId?: string) => Promise<void>;
  retryPrompt?: { message: UserMessage; entryId?: string };
  retryDisabled?: boolean;
  modelList?: ModelCatalogEntry[];
  onSelectModel?: (provider: string, modelId: string) => Promise<boolean>;
  onOpenModels?: (target?: ModelSettingsFocusTarget) => void;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  taskTiming?: TaskTiming;
  sessionId?: string;
  onOpenAutomation?: (automationId: string) => void;
  onOpenCommandExecution?: (data: CommandExecutionData) => void;
  completedGoal?: CompletedGoalBadge | null;
  isLastMessage?: boolean;
  hasToolProgress?: boolean;
  runInterruption?: RunInterruptionInfo | null;
  onContinueInterrupted?: (interruption: RunInterruptionInfo) => Promise<void>;
}

export const MessageView = memo(function MessageView(props: Props) {
  const history = props.mode === "history";
  return (
    <HistoryModeContext.Provider value={history}>
      <ToolRunActiveContext.Provider value={!history && (props.toolRunActive ?? props.isStreaming ?? false)}>
        <HistoryVersionContext.Provider value={props.historyVersion}>
          <ChatContentContextMenu cwd={props.cwd} sessionId={props.sessionId} onOpenFile={props.onOpenFile}>
            <DeferredEntryContent sessionId={props.sessionId} message={props.message} render={message => <MessageContent
              {...props}
              message={message}
              onFork={history ? undefined : props.onFork}
              onNavigate={history ? undefined : props.onNavigate}
              onEditFailed={history ? undefined : props.onEditFailed}
              onRetry={history ? undefined : props.onRetry}
              onRetryWithoutImages={history ? undefined : props.onRetryWithoutImages}
              onEditContent={history ? undefined : props.onEditContent}
              onOpenAutomation={history ? undefined : props.onOpenAutomation}
            />} />
          </ChatContentContextMenu>
        </HistoryVersionContext.Provider>
      </ToolRunActiveContext.Provider>
    </HistoryModeContext.Provider>
  );
});

const MessageContent = memo(function MessageContent({
  mode,
  messageActions,
  message,
  originalAssistantContent,
  isStreaming,
  intermediate,
  toolResults,
  modelNames,
  cwd,
  onOpenFile,
  entryId,
  onFork,
  forking,
  onNavigate,
  prevAssistantEntryId,
  onEditContent,
  onEditFailed,
  onRetry,
  onRetryWithoutImages,
  retryPrompt,
  retryDisabled,
  modelList,
  onSelectModel,
  onOpenModels,
  showTimestamp,
  prevTimestamp,
  taskTiming,
  sessionId,
  onOpenAutomation,
  onOpenCommandExecution,
  completedGoal,
  isLastMessage,
  hasToolProgress,
  runInterruption,
  onContinueInterrupted,
}: Props) {
  if (message.role === "user") {
    return (
      <UserMessageView
        messageActions={messageActions}
        message={message as UserMessage}
        cwd={cwd}
        onOpenFile={onOpenFile}
        entryId={entryId}
        onFork={onFork}
        forking={forking}
        onNavigate={onNavigate}
        prevAssistantEntryId={prevAssistantEntryId}
        onEditContent={onEditContent}
        onEditFailed={onEditFailed}
        onRetry={onRetry}
        onRetryWithoutImages={onRetryWithoutImages}
        retryDisabled={retryDisabled}
        sessionId={sessionId}
        modelList={modelList}
        onSelectModel={onSelectModel}
        onOpenModels={onOpenModels}
      />
    );
  }
  if (message.role === "assistant") {
    return (
      <AssistantMessageView
        messageActions={messageActions}
        message={message as AssistantMessage}
        originalAssistantContent={originalAssistantContent}
        isStreaming={isStreaming}
        intermediate={intermediate}
        toolResults={toolResults}
        modelNames={modelNames}
        cwd={cwd}
        onOpenFile={onOpenFile}
        showTimestamp={showTimestamp}
        prevTimestamp={prevTimestamp}
        taskTiming={taskTiming}
        sessionId={sessionId}
        entryId={entryId}
        onOpenAutomation={onOpenAutomation}
        onOpenCommandExecution={onOpenCommandExecution}
        onRetry={onRetry}
        retryPrompt={retryPrompt}
        retryDisabled={retryDisabled}
        completedGoal={completedGoal}
        isLastMessage={isLastMessage}
        hasToolProgress={hasToolProgress}
        runInterruption={runInterruption}
        onContinueInterrupted={onContinueInterrupted}
      />
    );
  }
  if (message.role === "toolResult") {
    if (message.toolName === "computer_control") return <ComputerStepCard result={message} />;
    return <ToolResultImages images={toolResultImages(message)} />;
  }
  if (message.role === "custom") {
    if (message.customType === BACKGROUND_COMPLETION_TYPE) {
      return <BackgroundCompletion message={message} actions={messageActions} />;
    }
    if ((message as CustomMessage).customType === WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE) return null;
    if ((message as CustomMessage).customType === "compaction") {
      return <div className="message-row"><CompactionMessageView message={message as CustomMessage} /><div className="message-hover-actions">{messageActions}</div></div>;
    }
    if (mode !== "history" && (message as CustomMessage).customType === "piora-automation") {
      const details = (message as CustomMessage).details as { automationId?: unknown; name?: unknown; rrule?: unknown } | undefined;
      return typeof details?.automationId === "string" ? (
        <div className="message-row">
          <AutomationCard
            automationId={details.automationId}
            fallbackName={typeof details.name === "string" ? details.name : undefined}
            fallbackRrule={typeof details.rrule === "string" ? details.rrule : undefined}
            onOpen={onOpenAutomation}
          />
          <div className="message-hover-actions">{messageActions}</div>
        </div>
      ) : null;
    }
    if ((message as CustomMessage).customType === "piora-subagent-completion") {
      const custom = message as CustomMessage;
      const rawSubagent = (custom.details as { subagent?: unknown } | undefined)?.subagent;
      if (hasSubagentProjection(rawSubagent)) {
        return (
          <SubagentCompletionCard
            record={projectSubagentDetail(rawSubagent)}
            rawText={getMessageText(custom.content)}
            sessionId={sessionId}
            cwd={cwd}
            onOpenFile={onOpenFile}
            messageActions={messageActions}
          />
        );
      }
    }
    return <CustomMessageView messageActions={messageActions} message={message as CustomMessage} cwd={cwd} onOpenFile={onOpenFile} />;
  }
  if (message.role === "bashExecution") {
    return <BashExecutionView messageActions={messageActions} message={message as BashExecutionMessage} sessionId={sessionId} cwd={cwd} onOpenCommandExecution={onOpenCommandExecution} />;
  }
  return null;
}, (prev, next) => {
  return prev.message === next.message
    && prev.mode === next.mode
    && prev.messageActions === next.messageActions
    && prev.originalAssistantContent === next.originalAssistantContent
    && prev.isStreaming === next.isStreaming
    && prev.intermediate === next.intermediate
    && haveSameRelevantToolResults(prev.message, prev.toolResults, next.toolResults)
    && prev.modelNames === next.modelNames
    && prev.taskTiming === next.taskTiming
    && prev.cwd === next.cwd
    && prev.onOpenFile === next.onOpenFile
    && prev.entryId === next.entryId
    && prev.onFork === next.onFork
    && prev.forking === next.forking
    && prev.onNavigate === next.onNavigate
    && prev.prevAssistantEntryId === next.prevAssistantEntryId
    && prev.onEditContent === next.onEditContent
    && prev.onEditFailed === next.onEditFailed
    && prev.onRetry === next.onRetry
    && prev.onRetryWithoutImages === next.onRetryWithoutImages
    && prev.retryPrompt === next.retryPrompt
    && prev.retryDisabled === next.retryDisabled
    && prev.modelList === next.modelList
    && prev.onSelectModel === next.onSelectModel
    && prev.onOpenModels === next.onOpenModels
    && prev.showTimestamp === next.showTimestamp
    && prev.prevTimestamp === next.prevTimestamp
    && prev.sessionId === next.sessionId
    && prev.onOpenAutomation === next.onOpenAutomation
    && prev.onOpenCommandExecution === next.onOpenCommandExecution
    && prev.completedGoal === next.completedGoal
    && prev.isLastMessage === next.isLastMessage
    && prev.hasToolProgress === next.hasToolProgress
    && prev.runInterruption === next.runInterruption
    && prev.onContinueInterrupted === next.onContinueInterrupted;
});

function AssistantMessageView({
  onRetry,
  retryPrompt,
  retryDisabled,
  messageActions,
  message,
  originalAssistantContent,
  isStreaming,
  intermediate,
  toolResults,
  cwd,
  onOpenFile,
  showTimestamp,
  prevTimestamp,
  taskTiming,
  sessionId,
  entryId,
  onOpenAutomation,
  onOpenCommandExecution,
  completedGoal,
  isLastMessage,
  hasToolProgress,
  runInterruption,
  onContinueInterrupted,
}: {
  onRetry?: Props["onRetry"];
  retryPrompt?: Props["retryPrompt"];
  retryDisabled?: boolean;
  messageActions?: ReactNode;
  message: AssistantMessage;
  originalAssistantContent?: AssistantContentBlock[];
  isStreaming?: boolean;
  intermediate?: boolean;
  toolResults?: Pick<ReadonlyMap<string, ToolResultMessage>, "get">;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: OpenFileReference;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  taskTiming?: TaskTiming;
  sessionId?: string;
  entryId?: string;
  onOpenAutomation?: (automationId: string) => void;
  onOpenCommandExecution?: (data: CommandExecutionData) => void;
  completedGoal?: CompletedGoalBadge | null;
  isLastMessage?: boolean;
  hasToolProgress?: boolean;
  runInterruption?: RunInterruptionInfo | null;
  onContinueInterrupted?: (interruption: RunInterruptionInfo) => Promise<void>;
}) {
  const { t } = useI18n();
  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const historyMode = useContext(HistoryModeContext);
  const elapsed = taskTiming?.outcome ? taskElapsedMs(taskTiming, 0) : null;
  const responseDuration = elapsed === null ? null : formatStatusDuration(elapsed);
  const messageSourceId = sessionId ? `${sessionId}:${message.timestamp}` : undefined;
  const originalBlocks = originalAssistantContent ?? message.content;
  const blockItems = (Array.isArray(message.content) ? message.content : [])
    .map((block, originalIndex) => ({
      block,
      originalIndex,
      // Final projection can move the answer to a different virtual row and
      // omit preceding thinking/tool blocks. Keep the artifact on the SDK block.
      htmlArtifactSourceId: block.type === "text" && messageSourceId
        ? `${messageSourceId}:${(block as TextContent).deferredTextIndex ?? originalBlocks.indexOf(block)}`
        : undefined,
    }))
    .filter(({ block }) => !isEmptyThinkingBlock(block, { isStreaming }));
  const blocks = blockItems.map(({ block }) => block);
  const blockGroups: { process: boolean; collaboration: boolean; items: typeof blockItems }[] = [];
  for (const item of blockItems) {
    const standaloneTool = item.block.type === "toolCall" && (
      isSubagentTool(item.block.toolName)
      || item.block.toolName === "piora_submit_plan"
      || item.block.toolName === "piora_request_user_input"
    );
    const process = item.block.type === "thinking" || (item.block.type === "toolCall" && !standaloneTool);
    const previous = blockGroups.at(-1);
    const collaboration = isNamedAssignment(item.block);
    if (previous && ((process && previous.process) || (collaboration && previous.collaboration))) previous.items.push(item);
    else blockGroups.push({ process, collaboration, items: [item] });
  }
  const hideFooter = intermediate || isStreaming || blocks.some((block) => block.type === "toolCall");
  const providerError = getAssistantErrorMessage(message, { isStreaming });
  const providerErrorDetail = providerError ? summarizeProviderError(providerError) : null;
  const reportedModel = providerError && (message.providerModelId || reportedModelId(providerError));
  const timeout = providerError ? modelTimeoutDisplay(providerError) : null;
  const providerErrorSummary = timeout
    ? t(timeout.key, "seconds" in timeout ? { seconds: timeout.seconds } : undefined)
    : providerErrorDetail?.code === "model_output_budget"
      ? t("chat.modelOutputBudgetError")
      : providerErrorDetail?.summary ?? "";
  const assistantInterruption = deriveAssistantInterruption(message, {
    isStreaming,
    isLastMessage,
    hasToolProgress,
    serverInterruption: runInterruption,
  });
  const stopped = isAssistantAborted(message, { isStreaming }) && !assistantInterruption?.overridesAbortedNotice;
  const retryInFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const blockItemsRef = useRef(blockItems);
  blockItemsRef.current = blockItems;

  // Streaming-based timing for thinking blocks
  const blockStartTimesRef = useRef<Map<number, number>>(new Map());
  const [streamingDurations, setStreamingDurations] = useState<Map<number, number>>(new Map());

  // Thinking duration derived from file timestamps: time from prev message end to this message end
  const thinkingDurationFromFile = useMemo<number | undefined>(() => {
    if (!message.timestamp || !prevTimestamp) return undefined;
    const secs = Math.round((message.timestamp - prevTimestamp) / 1000);
    return secs > 0 ? secs : undefined;
  }, [message.timestamp, prevTimestamp]);

  // Tool call durations derived from session file timestamps (accurate for completed messages)
  const toolCallDurations = useMemo<Map<string, number>>(() => {
    const map = new Map<string, number>();
    if (!toolResults || !message.timestamp) return map;
    for (const block of message.content) {
      if (block.type !== "toolCall") continue;
      const result = toolResults.get(block.toolCallId);
      if (result?.timestamp && message.timestamp) {
        const secs = Math.round((result.timestamp - message.timestamp) / 1000);
        if (secs > 0) map.set(block.toolCallId, secs);
      }
    }
    return map;
  }, [toolResults, message.content, message.timestamp]);

  const textContent = blocks
    .filter((b): b is TextContent => b?.type === "text")
    .map((b) => (typeof b.text === "string" ? b.text : ""))
    .join("\n");

  const copyContent = () => {
    copyText(textContent).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  useEffect(() => {
    if (!isStreaming) {
      // Finalise any un-finished thinking block durations on stream end
      const now = new Date().getTime();
      setStreamingDurations((prev: Map<number, number>) => {
        const next = new Map(prev);
        for (const [idx, start] of blockStartTimesRef.current) {
          if (!next.has(idx)) next.set(idx, Math.round((now - start) / 1000));
        }
        return next;
      });
      return;
    }
    const tick = () => {
      const items = blockItemsRef.current;
      const now = Date.now();
      items.forEach(({ originalIndex }) => {
        if (!blockStartTimesRef.current.has(originalIndex)) blockStartTimesRef.current.set(originalIndex, now);
      });
      setStreamingDurations((prev: Map<number, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < items.length - 1; i++) {
          const originalIndex = items[i].originalIndex;
          const nextOriginalIndex = items[i + 1].originalIndex;
          if (!next.has(originalIndex) && blockStartTimesRef.current.has(originalIndex)) {
            const start = blockStartTimesRef.current.get(originalIndex)!;
            const nextStart = blockStartTimesRef.current.get(nextOriginalIndex) ?? now;
            next.set(originalIndex, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    const id = setInterval(tick, 300);
    return () => clearInterval(id);
  }, [isStreaming]);

  if (blocks.length === 0 && !isStreaming && !providerError && !stopped && !assistantInterruption) return null;

  return (
    <div
      className="message-row message-row-assistant"
      data-streaming={isStreaming ? "true" : "false"}
      data-intermediate={hideFooter ? "true" : undefined}
      style={{ marginBottom: hideFooter ? 0 : 16 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <ReplyFiles cwd={cwd} sessionId={sessionId} onOpenFile={hideFooter || providerError || stopped || assistantInterruption ? undefined : onOpenFile}>
        {blockGroups.map((group) => {
          const key = `${entryId ?? "stream"}-${group.items[0].originalIndex}`;
          const content = group.items.map(({ block, originalIndex, htmlArtifactSourceId }) => (
            <BlockView
              key={`${entryId ?? "stream"}-${originalIndex}`}
              block={block}
              toolResults={toolResults}
              isStreaming={isStreaming && (block.type !== "thinking" || originalIndex === blockItems.at(-1)?.originalIndex)}
              streamingDuration={streamingDurations.get(originalIndex) ?? (block.type === "thinking" ? thinkingDurationFromFile : undefined)}
              toolCallDurations={toolCallDurations}
              cwd={cwd}
              onOpenFile={onOpenFile}
              sessionId={sessionId}
              entryId={entryId}
              blockIndex={originalIndex}
              htmlArtifactSourceId={htmlArtifactSourceId}
              onOpenAutomation={onOpenAutomation}
              onOpenCommandExecution={onOpenCommandExecution}
            />
          ));
          if (group.collaboration && group.items.length > 1) {
            return <CollaborationGroup key={key} blocks={group.items.map(item => item.block)} results={toolResults}>{content}</CollaborationGroup>;
          }
          return group.process ? (
            <ProcessStack
              key={key}
              stateKey={key}
              count={group.items.length}
              timeRanges={[processTimeRange(group.items.map(({ block }) => block), message.timestamp, prevTimestamp, toolResults)]}
            >
              {content}
            </ProcessStack>
          ) : (
            <div key={key} className="message-answer-block">{content}</div>
          );
        })}
      </ReplyFiles>

      {(providerError || stopped) && (
        <div
          role={stopped ? "status" : "alert"}
          style={{
            marginTop: blocks.length > 0 ? 8 : 0,
            padding: "7px 10px",
            border: stopped ? "1px solid var(--border)" : "1px solid rgba(239,68,68,0.3)",
            borderRadius: "var(--radius-control)",
            background: stopped ? "var(--bg-panel)" : "rgba(239,68,68,0.07)",
            color: stopped ? "var(--text-muted)" : "#ef4444",
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-sm)",
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {!stopped && message.provider && message.model && (
            <div data-request-model style={{ fontWeight: 600 }}>{t("chat.requestModel", { model: message.provider + "/" + message.model })}</div>
          )}
          {!stopped && reportedModel && reportedModel !== message.model && (
            <div data-provider-model style={{ color: "var(--text-muted)" }}>{t("chat.reportedModel", { model: reportedModel })}</div>
          )}
          {stopped ? t("chat.generationStopped") : message.rpmCount ? t("chat.rpmCount", { count: message.rpmCount }) : t("chat.providerError", { reason: providerErrorSummary })}
          {!stopped && (providerErrorDetail?.structured || timeout || message.rpmCount) && (
            <details>
              <summary>{t("chat.providerErrorDetails")}{providerErrorDetail?.code ? ` · ${providerErrorDetail.code}` : ""}</summary>
              <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "8px 0 0" }}>{providerError}</pre>
            </details>
          )}
          {!stopped && !(message.rpmCount && intermediate) && (onRetry && retryPrompt || (hasToolProgress && onContinueInterrupted)) && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
              {hasToolProgress && onContinueInterrupted && (
                <button
                  type="button"
                  className="message-delete-button"
                  data-interruption-action="continue"
                  disabled={retryDisabled || retrying}
                  onClick={() => {
                    if (retryDisabled || retryInFlight.current) return;
                    retryInFlight.current = true;
                    setRetrying(true);
                    setRetryError(null);
                    const info: RunInterruptionInfo = runInterruption ?? {
                      kind: timeout ? "timeout" : "provider_error",
                      reason: "model_error",
                      detail: providerErrorSummary || providerError || undefined,
                      timestamp: message.timestamp ?? Date.now(),
                      hasToolProgress: true,
                      resumable: true,
                    };
                    void onContinueInterrupted(info)
                      .catch(reason => setRetryError(reason instanceof Error ? reason.message : String(reason)))
                      .finally(() => { retryInFlight.current = false; setRetrying(false); });
                  }}
                >
                  <AliIcon name="play" size={12} />{t("chat.interrupted.continue")}
                </button>
              )}
              {onRetry && retryPrompt && (
                <button
                  type="button"
                  className="message-delete-button"
                  disabled={retryDisabled || retrying}
                  title={t("chat.retryMessageTitle")}
                  onClick={() => {
                    if (retryDisabled || retryInFlight.current) return;
                    retryInFlight.current = true;
                    setRetrying(true);
                    setRetryError(null);
                    void onRetry(retryPrompt.message, retryPrompt.entryId)
                      .catch(reason => setRetryError(reason instanceof Error ? reason.message : String(reason)))
                      .finally(() => { retryInFlight.current = false; setRetrying(false); });
                  }}
                >
                  <AliIcon name="reload" size={12} />{hasToolProgress && onContinueInterrupted ? t("chat.interrupted.retryFromScratch") : t("chat.retryMessage")}
                </button>
              )}
              {retryError && <span role="alert">{retryError}</span>}
            </div>
          )}
        </div>
      )}

      {assistantInterruption && (
        <InterruptionNotice
          interruption={assistantInterruption.interruption}
          hasToolProgress={hasToolProgress}
          disabled={retryDisabled}
          marginTop={blocks.length > 0 ? 8 : 0}
          onContinue={onContinueInterrupted}
          onRetry={onRetry && retryPrompt ? () => onRetry(retryPrompt.message, retryPrompt.entryId) : undefined}
        />
      )}

      {!hideFooter && (
        <div className="message-response-meta" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
          {responseDuration && !isStreaming && (
            <span data-response-task-duration title={t("chat.taskDuration.hint")} style={{ fontSize: "var(--text-xs)", color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>
              {t("chat.taskDuration.total")} {responseDuration}
            </span>
          )}
          {completedGoal && !isStreaming && <GoalAchievedBadge completedGoal={completedGoal} />}
          {textContent && !isStreaming && !historyMode && (
            <button
              onClick={copyContent}
              title={t("i18n.copyMessage")}
              style={{
                display: "flex", alignItems: "center", gap: 4,
                padding: "3px 8px", height: 22,
                background: "none", border: "none",
                borderRadius: "var(--radius-control)",
                color: copied ? "var(--accent)" : "var(--text-dim)",
                cursor: "pointer",
                fontSize: "var(--text-xs)", fontWeight: 400,
                whiteSpace: "nowrap",
                opacity: hovered ? 1 : 0,
                pointerEvents: hovered ? "auto" : "none",
                transition: "opacity 0.12s, color 0.12s",
              }}
              onMouseEnter={(e) => { if (!copied) e.currentTarget.style.color = "var(--accent)"; }}
              onMouseLeave={(e) => { if (!copied) e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              {copied ? <AliIcon name="check" size={11} /> : <AliIcon name="copy" size={11} />}
              {copied ? t("i18n.copied") : t("i18n.copy")}
            </button>
          )}
          {!isStreaming ? <span className="message-hover-actions" style={{ marginLeft: "auto" }}>{messageActions}</span> : null}
          {time && !isStreaming && (
            <span style={{ fontSize: "var(--text-xs)", color: "var(--text-dim)" }}>{time}</span>
          )}
        </div>
      )}
    </div>
  );
}

function BlockView({
  block,
  toolResults,
  isStreaming,
  streamingDuration,
  toolCallDurations,
  cwd,
  onOpenFile,
  sessionId,
  entryId,
  blockIndex,
  htmlArtifactSourceId,
  onOpenAutomation,
  onOpenCommandExecution,
}: {
  block: AssistantContentBlock;
  toolResults?: Pick<ReadonlyMap<string, ToolResultMessage>, "get">;
  isStreaming?: boolean;
  streamingDuration?: number;
  toolCallDurations?: Map<string, number>;
  cwd?: string;
  onOpenFile?: OpenFileReference;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
  htmlArtifactSourceId?: string;
  onOpenAutomation?: (automationId: string) => void;
  onOpenCommandExecution?: (data: CommandExecutionData) => void;
}) {
  if (block.type === "text") {
    return <MarkdownBody className="markdown-assistant-message" isStreaming={isStreaming} htmlArtifactSourceId={htmlArtifactSourceId}
      cwd={cwd} sourceSessionId={sessionId} onOpenFile={onOpenFile}>{(block as TextContent).text}</MarkdownBody>;
  }
  if (block.type === "thinking") {
    const thinkingBlock = block as ThinkingContent;
    return (
      <ThinkingBlock
        block={thinkingBlock}
        duration={streamingDuration}
        isStreaming={isStreaming}
        cwd={cwd}
        onOpenFile={onOpenFile}
        sessionId={sessionId}
        entryId={entryId}
        blockIndex={thinkingBlock.deferredBlockIndex ?? blockIndex}
      />
    );
  }
  if (block.type === "toolCall") {
    const tc = block as ToolCallContent;
    const result = toolResults?.get(tc.toolCallId);
    const duration = toolCallDurations?.get(tc.toolCallId);
    if (tc.toolName === "computer_control") {
      return <ComputerStepCard block={tc} result={result} preparing={isStreaming} duration={duration} />;
    }
    const images = toolResultImages(result);
    const card = isSubagentTool(tc.toolName) ? (
      <SubagentTaskCard
        sessionId={sessionId}
        toolCallId={tc.toolCallId}
        toolName={tc.toolName}
        input={tc.input}
        seed={(result?.details as { subagent?: SubagentDetail } | undefined)?.subagent}
        toolResult={result}
        cwd={cwd}
        onOpenFile={onOpenFile}
      />
    ) : (
      <ToolCallBlock
        block={tc}
        preparing={isStreaming}
        result={result}
        duration={duration}
        cwd={cwd}
        sessionId={sessionId}
        onOpenFile={onOpenFile}
        onOpenAutomation={onOpenAutomation}
        onOpenCommandExecution={onOpenCommandExecution}
      />
    );
    return images.length ? <>{card}<ToolResultImages images={images} /></> : card;
  }
  return null;
}
