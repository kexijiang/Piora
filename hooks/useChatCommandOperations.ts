"use client";

import { latestTaskTiming, mergeTaskTiming, type TaskTiming } from "@/lib/task-timing";
import { mergeResponseTaskTimings, type ResponseTaskTiming } from "@/lib/response-task-timing";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SharedCommandStreamChannel } from "@/lib/shared-command-stream";
import { AgentCommandError, sendAgentCommand } from "@/lib/agent-client";
import { createChatCommandOperation, parseChatInput, persistentChatInputOptions } from "@/lib/chat-command-input";
import type { ChatCommandCatalog, ChatCommandView, ChatInputOptions } from "@/lib/chat-command-types";
import type { DispatchReceipt, SessionCommandEvent } from "@/lib/session-message-types";
import { dismissPendingPrompt, confirmPendingPrompts, readPendingPrompts, savePendingPrompt, PROMPT_RECOVERY_CONFIRMED_EVENT, type PendingPrompt } from "@/lib/prompt-recovery";
import { type AttachedFile } from "@/lib/file-attachments";
import type { AttachedImage } from "./useAgentSession";
import type { PromptMaterialReference } from "@/lib/prompt-material-format";
import { hydrateDraft } from "@/lib/draft-store";
import { useI18n } from "./useI18n";
import { isTerminalCommandStatus as terminal, mergeChatCommandViews, recoverChatCommandViews } from "@/lib/chat-command-views";
import type { ChatStateBundle } from "@/lib/session-index/state-bundle-types";
import { fetchChatCommandSnapshot, fetchChatStateBundle, type ChatCommandSnapshot } from "./session/session-state-client";
import { observeEventStreamNonBlocking } from "./session/event-stream-connection";
import { useCommandStreamLease } from "./session/useCommandStreamLease";
import type { beginInterruptSubmission } from "./session/interrupt-submission";

interface Options {
  /** Stable for the lifetime of this chat, including new-session promotion. */
  conversationKey: string;
  sessionId: string | null;
  scope: string;
  timingPromptIds?: string[];
  catalog: ChatCommandCatalog;
  ensureSession(): Promise<string | null>;
  loadCatalog(): Promise<ChatCommandCatalog>;
  connectModelEvents(sessionId: string): Promise<void>;
  resumeQueuedInput?(record: ChatCommandView, restore: () => Promise<PendingPrompt["draft"]>, send: () => Promise<ChatCommandView>): Promise<ChatCommandView>;
  uploadFiles(files: AttachedFile[]): Promise<PromptMaterialReference[]>;
  onAccepted(): void;
  beginInterrupt?(id: string): ReturnType<typeof beginInterruptSubmission>;
  onFinished(record: ChatCommandView): void;
  sharedCommandStream?: SharedCommandStreamChannel;
  deferStandaloneStream?: boolean;
  running?: boolean;
  initialBundle?: ChatStateBundle | null;
}

export function useChatCommandOperations(options: Options) {
  const { t, locale } = useI18n();
  const latest = useRef(options);
  latest.current = options;
  const [localSessionId, setLocalSessionId] = useState<string | null>(null);
  const [taskTiming, setTaskTiming] = useState<TaskTiming | null>(null);
  const [taskTimings, setTaskTimings] = useState<ResponseTaskTiming[]>([]);
  const [records, setRecords] = useState<ChatCommandView[]>([]);
  const [fallbackBundle, setFallbackBundle] = useState<ChatCommandSnapshot | null>(null);
  const [streamIntent, setStreamIntent] = useState<{ sessionId: string } | null>(null);
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const notified = useRef(new Set<string>());
  const generation = useRef(0);
  const submitting = useRef(new Set<string>());
  const sessionId = options.sessionId ?? localSessionId;
  const sessionRef = useRef(sessionId);
  const loadedTimings = useRef<{ sessionId: string; ids: Set<string> } | null>(null);
  const lastRefreshAtRef = useRef(0);
  sessionRef.current = sessionId;
  const sharedStreamSessionId = useSyncExternalStore(
    useCallback((listener) => options.sharedCommandStream?.subscribeState(listener) ?? (() => {}), [options.sharedCommandStream]),
    () => options.sharedCommandStream?.getActiveSessionId() ?? null,
    () => null,
  );
  const usingSharedStream = Boolean(sessionId && options.sharedCommandStream && sharedStreamSessionId === sessionId);
  const suppliedBundle = options.initialBundle ?? fallbackBundle;
  const bundle = suppliedBundle?.sessionId === sessionId ? suppliedBundle : null;
  const hasActiveCommands = records.some(record => record.targetSessionId === sessionId && !terminal(record.status));
  const needsStandaloneStream = useCommandStreamLease(
    sessionId, !usingSharedStream && (!options.deferStandaloneStream || hasActiveCommands),
    hasActiveCommands || (options.running ?? bundle?.running ?? false), streamIntent,
  );
  useEffect(() => {
    const confirmed = (event: Event) => {
      const ids = (event as CustomEvent<string[]>).detail;
      if (!Array.isArray(ids)) return;
      setRecords(current => current.filter(record => !record.local || !ids.includes(record.idempotencyKey)));
    };
    window.addEventListener(PROMPT_RECOVERY_CONFIRMED_EVENT, confirmed);
    return () => window.removeEventListener(PROMPT_RECOVERY_CONFIRMED_EVENT, confirmed);
  }, []);

  const refresh = useCallback(async (offset = 0) => {
    const sid = sessionRef.current;
    if (!sid) return;
    const query = new URLSearchParams({ view: "operations", offset: String(offset) });
    if (latest.current.timingPromptIds) {
      query.set("scope", "chat");
      for (const id of latest.current.timingPromptIds.slice(-80)) query.append("timingPromptId", id);
    }
    for (const record of recordsRef.current.filter(record => record.targetSessionId === sid && !record.operation && !record.local && !terminal(record.status)).slice(0, 100)) query.append("trackedCommandId", record.commandId);
    for (const record of recordsRef.current.filter(record => record.targetSessionId === sid && record.local).slice(0, 100)) query.append("trackedPromptId", record.idempotencyKey);
    const response = await fetch(`/api/sessions/${encodeURIComponent(sid)}/submissions?${query}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as { items: ChatCommandView[]; nextOffset: number | null; taskTiming?: TaskTiming | null; taskTimings?: ResponseTaskTiming[] };
    if (sessionRef.current !== sid) return;
    lastRefreshAtRef.current = Date.now();
    setRecords(current => mergeChatCommandViews(current.filter(record => record.targetSessionId === sid || record.local && submitting.current.has(record.idempotencyKey)), body.items));
    setTaskTiming(current => mergeTaskTiming(current, body.taskTiming ?? null));
    setTaskTimings(current => mergeResponseTaskTimings(current.filter(record => record.taskTiming.sessionId === sid), body.taskTimings ?? []));
    setNextOffset(body.nextOffset);
    await Promise.all(body.items.filter(record => !record.operation && record.status === "cancelled").map(record => dismissPendingPrompt(record.idempotencyKey)));
    const completed = body.items.filter(record => record.status === "completed" && record.operation && record.attachments === 0);
    await confirmPendingPrompts(completed.map(record => record.idempotencyKey));
    for (const record of body.items.filter(record => terminal(record.status))) {
      if (notified.current.has(record.commandId)) continue;
      notified.current.add(record.commandId);
      if (offset > 0 && !query.getAll("trackedCommandId").includes(record.commandId)
        && !query.getAll("trackedPromptId").includes(record.idempotencyKey)) continue;
      latest.current.onFinished(record);
    }
  }, []);

  useEffect(() => {
    const activeGeneration = ++generation.current;
    setLocalSessionId(null);
    setRecords([]);
    setTaskTiming(null);
    setTaskTimings([]);
    setNextOffset(null);
    setConnectionError(null);
    setFallbackBundle(null);
    setStreamIntent(null);
    loadedTimings.current = null;
    notified.current.clear();
    return () => { generation.current = activeGeneration + 1; };
  }, [options.conversationKey]);

  useEffect(() => {
    let disposed = false;
    const scope = sessionId ?? options.scope;
    void readPendingPrompts(scope).then(pending => {
      if (disposed) return;
      const recovered = recoverChatCommandViews(pending.filter(record => !submitting.current.has(record.id)), latest.current.catalog, sessionId);
      setRecords(current => mergeChatCommandViews(current, recovered));
    }).catch(() => { if (!disposed) setConnectionError(t("chatCommands.connectionRecovering")); });
    return () => { disposed = true; };
  }, [sessionId, options.scope, t]);

  const externalBundle = options.initialBundle !== undefined;
  const externalFallback = options.initialBundle === null && !options.deferStandaloneStream;
  useEffect(() => {
    if (!sessionId || (externalBundle && !externalFallback)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void readPendingPrompts(sessionId).catch(() => []).then(async pending => {
      if (signal.aborted) return null;
      const ids = latest.current.timingPromptIds ?? [];
      const keys = pending.map(record => record.id);
      const bundle = externalBundle ? null : await fetchChatStateBundle(
        sessionId, ids, AbortSignal.any([signal, AbortSignal.timeout(10_000)]), keys,
      ).catch(() => null);
      return bundle ?? fetchChatCommandSnapshot(sessionId, ids, keys, signal);
    }).then(value => {
      if (!signal.aborted) setFallbackBundle(value);
    }).catch(() => {});
    return () => controller.abort();
  }, [externalBundle, externalFallback, sessionId]);

  useEffect(() => {
    if (!bundle) return;
    const sid = bundle.sessionId;
    const { items, taskTiming: latestTiming, nextOffset } = bundle.commandSnapshot;
    const loaded = loadedTimings.current?.sessionId === sid ? loadedTimings.current : { sessionId: sid, ids: new Set<string>() };
    for (const id of bundle.timingPromptIds) loaded.ids.add(id);
    loadedTimings.current = loaded;
    lastRefreshAtRef.current = Date.now();
    setRecords(current => mergeChatCommandViews(current.filter(record => record.targetSessionId === sid || record.local && submitting.current.has(record.idempotencyKey)), items));
    setTaskTiming(current => mergeTaskTiming(current, latestTiming));
    setNextOffset(nextOffset);
    const operationTimings = items.flatMap(record => record.taskTiming ? [{ idempotencyKey: record.idempotencyKey, taskTiming: record.taskTiming }] : []);
    setTaskTimings(current => mergeResponseTaskTimings(current.filter(record => record.taskTiming.sessionId === sid), [...bundle.taskTimings, ...operationTimings]));
    for (const item of items) {
      if (terminal(item.status)) notified.current.add(item.commandId);
      if (!item.operation && item.status === "cancelled") void dismissPendingPrompt(item.idempotencyKey).catch(() => {});
    }
    const completed = items.filter(record => record.status === "completed" && record.operation && record.attachments === 0);
    void confirmPendingPrompts(completed.map(record => record.idempotencyKey)).catch(() => {});
  }, [bundle]);

  useEffect(() => {
    if (!sessionId || !bundle || !options.timingPromptIds?.length) return;
    const loaded = loadedTimings.current;
    if (!loaded || loaded.sessionId !== sessionId) return;
    const ids = options.timingPromptIds.slice(-80).filter(id => !loaded.ids.has(id));
    if (!ids.length) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ view: "timings" });
    for (const id of ids) query.append("timingPromptId", id);
    void fetch("/api/sessions/" + encodeURIComponent(sessionId) + "/submissions?" + query, {
      signal: controller.signal, cache: "no-store",
    }).then(async response => {
      if (!response.ok) return;
      const result = await response.json() as { taskTimings?: ResponseTaskTiming[] };
      if (controller.signal.aborted || sessionRef.current !== sessionId) return;
      for (const id of ids) loaded.ids.add(id);
      setTaskTimings(current => mergeResponseTaskTimings(current, result.taskTimings ?? []));
    }).catch(() => {});
    return () => controller.abort();
  }, [bundle, options.timingPromptIds, sessionId]);

  useEffect(() => {
    if (!sessionId || (!usingSharedStream && !needsStandaloneStream)) return;
    const sid = sessionId;
    const sharedStream = options.sharedCommandStream;
    let disposed = false;
    let sseHealthy = false;
    const recover = () => { void refresh().catch(() => { if (!disposed) setConnectionError(t("chatCommands.connectionRecovering")); }); };
    const handlePayload = (payload: unknown) => {
      if (disposed || sessionRef.current !== sid) return;
      try {
        const data = payload as Omit<SessionCommandEvent, "type"> & { operations?: ChatCommandView[]; type: string; hasMore?: boolean };
        if (data.type === "command_snapshot" && data.operations) {
          sseHealthy = true;
          const pending = new Set(recordsRef.current.filter(record => record.targetSessionId === sid && (record.local || !terminal(record.status))).map(record => record.idempotencyKey));
          for (const record of data.operations) {
            if (!terminal(record.status) || notified.current.has(record.commandId)) continue;
            notified.current.add(record.commandId);
            if (pending.has(record.idempotencyKey)) latest.current.onFinished(record);
          }
          setRecords(current => mergeChatCommandViews(current.filter(record => record.targetSessionId === sid || record.local && submitting.current.has(record.idempotencyKey)), data.operations!));
          setTaskTiming(current => mergeTaskTiming(current, latestTaskTiming(data.operations!)));
          const snapshotTimings = data.operations.flatMap(record =>
            record.taskTiming ? [{ idempotencyKey: record.idempotencyKey, taskTiming: record.taskTiming }] : [],
          );
          if (snapshotTimings.length) {
            setTaskTimings(current => mergeResponseTaskTimings(
              current.filter(record => record.taskTiming.sessionId === sid),
              snapshotTimings,
            ));
          }
          setNextOffset(data.hasMore ? 50 : null);
          setConnectionError(null);
          const snapshotIds = new Set(data.operations.map(record => record.commandId));
          const snapshotPromptIds = new Set(data.operations.map(record => record.idempotencyKey));
          const needsReconcile = data.operations.some(record => record.status === "cancelled" && pending.has(record.idempotencyKey)) || recordsRef.current.some(record =>
            record.targetSessionId === sid
            && (
              (record.local && !snapshotPromptIds.has(record.idempotencyKey))
              || (!record.local && !record.operation && !terminal(record.status) && !snapshotIds.has(record.commandId))
            ),
          );
          if (needsReconcile) recover();
        } else if (data.commandId && data.idempotencyKey && data.status) {
          sseHealthy = true;
          const record: ChatCommandView = { commandId: data.commandId, idempotencyKey: data.idempotencyKey, targetSessionId: sid,
            acceptedAt: data.acceptedAt ?? data.timestamp, taskTiming: data.taskTiming, status: data.status, revision: data.revision, queuePaused: data.queuePaused, operation: data.operation, errorCode: data.errorCode, errorMessage: data.errorMessage, preview: data.preview };
          setTaskTiming(current => data.taskTiming === null && current?.commandId === data.commandId
            ? null : mergeTaskTiming(current, data.taskTiming ?? null));
          setTaskTimings(current => data.taskTiming === null
            ? current.filter(record => record.taskTiming.commandId !== data.commandId)
            : data.taskTiming ? mergeResponseTaskTimings(current, [{ idempotencyKey: data.idempotencyKey!, taskTiming: data.taskTiming }]) : current);
          setRecords(current => mergeChatCommandViews(current, [record]));
          if (terminal(data.status)) {
            if (!notified.current.has(record.commandId)) { notified.current.add(record.commandId); latest.current.onFinished(record); }
            if (record.operation || data.status === "cancelled" || data.taskTiming === undefined) recover();
          }
        } else if (data.type === "command_stream_error") {
          sseHealthy = false;
          setConnectionError(t("chatCommands.connectionRecovering"));
        }
      } catch { setConnectionError(t("chatCommands.connectionRecovering")); }
    };
    const handleStreamError = () => {
      sseHealthy = false;
      if (!disposed) { setConnectionError(t("chatCommands.connectionRecovering")); recover(); }
    };
    let unsubscribeStream = () => {};
    if (usingSharedStream && sharedStream) {
      unsubscribeStream = sharedStream.subscribe(sid, handlePayload, handleStreamError);
    } else {
      const source = new EventSource(`/api/agent/${encodeURIComponent(sid)}/events?scope=commands`);
      source.onmessage = event => {
        try {
          handlePayload(JSON.parse(event.data));
        } catch {
          if (!disposed && sessionRef.current === sid) setConnectionError(t("chatCommands.connectionRecovering"));
        }
      };
      source.onerror = handleStreamError;
      unsubscribeStream = () => source.close();
    }
    const reconcileOnInterval = () => {
      if (document.visibilityState === "hidden") return;
      if (!sseHealthy) {
        recover();
        return;
      }
      const hasPending = recordsRef.current.some(
        record => record.targetSessionId === sid && (record.local || !terminal(record.status)),
      );
      if (hasPending && Date.now() - lastRefreshAtRef.current >= 30_000) recover();
    };
    const reconcileOnWake = () => {
      if (document.visibilityState === "hidden") return;
      if (!sseHealthy || Date.now() - lastRefreshAtRef.current >= 5_000) recover();
    };
    const timer = setInterval(reconcileOnInterval, 2500);
    window.addEventListener("online", reconcileOnWake);
    document.addEventListener("visibilitychange", reconcileOnWake);
    return () => { disposed = true; unsubscribeStream(); clearInterval(timer); window.removeEventListener("online", reconcileOnWake); document.removeEventListener("visibilitychange", reconcileOnWake); };
  }, [sessionId, refresh, t, usingSharedStream, options.sharedCommandStream, needsStandaloneStream]);

  const submit = useCallback(async (message: string, images: AttachedImage[] = [], files: AttachedFile[] = [], onDurable?: (id?: string) => void, inputOptions: ChatInputOptions = {}, retryOfPromptIds?: string[]) => {
    const initial = latest.current;
    const currentGeneration = generation.current;
    let catalog = initial.catalog;
    let parsed = parseChatInput(message, catalog, { ...inputOptions, hasAttachments: Boolean(images.length || files.length), hasNonImageAttachments: files.length > 0 });
    if (parsed.kind === "invalid" && parsed.code === "UNKNOWN_COMMAND") {
      catalog = await initial.loadCatalog();
      parsed = parseChatInput(message, catalog, { ...inputOptions, hasAttachments: Boolean(images.length || files.length), hasNonImageAttachments: files.length > 0 });
    }
    if (parsed.kind === "invalid") throw new Error(t(`chatCommands.error.${parsed.code}`, { name: parsed.name }));
    const id = inputOptions.submissionId ?? crypto.randomUUID();
    const timestamp = Date.now();
    const operation = parsed.kind === "command" ? createChatCommandOperation(message, catalog, parsed, inputOptions) : undefined;
    const draft = { value: message, files: files.map(file => ({ ...file })), images: images.map(({ data, mimeType }) => ({ data, mimeType })), ...(retryOfPromptIds?.length ? { retryOfPromptIds } : {}), commandInput: persistentChatInputOptions(inputOptions) };
    let recovery: PendingPrompt = { id, scope: initial.scope, draft, message: { role: "user", content: message, timestamp, clientPromptId: id, commandSubmission: true, recoveryDraft: draft } };
    const local: ChatCommandView = { commandId: `pending-${id}`, idempotencyKey: id, targetSessionId: initial.sessionId ?? "", acceptedAt: timestamp, status: "accepted", operation, preview: message, attachments: images.length + files.length, local: true };
    submitting.current.add(id);
    setRecords(current => mergeChatCommandViews(current, [local]));
    const interrupt = !operation && (inputOptions.delivery === "interrupt" || inputOptions.delivery === "interrupt_stop")
      ? initial.beginInterrupt?.(id) : undefined;
    let acknowledged: DispatchReceipt | undefined;
    try {
      await savePendingPrompt(recovery);
      if (generation.current !== currentGeneration) return false;
      onDurable?.(id);
      const sid = await initial.ensureSession();
      if (!sid) throw new Error(t("chatCommands.sessionUnavailable"));
      recovery = { ...recovery, scope: sid };
      await savePendingPrompt(recovery);
      if (generation.current !== currentGeneration) return false;
      setLocalSessionId(sid);
      setStreamIntent({ sessionId: sid });
      setRecords(current => current.map(record => record.idempotencyKey === id ? { ...record, targetSessionId: sid } : record));
      const materials = await initial.uploadFiles(files.filter(file => !file.path && file.text != null));
      const needsModelStream = operation?.command.source !== "builtin" || operation.afterPrompt || !operation;
      const modelStreamReady = needsModelStream
        ? await observeEventStreamNonBlocking(initial.connectModelEvents, sid, () => generation.current === currentGeneration)
        : true;
      if (generation.current !== currentGeneration) return false;
      const localFiles = files.filter(file => file.path);
      const effectiveMessage = message;
      const receipt = await sendAgentCommand<DispatchReceipt>(sid, { type: "submit_input", message: effectiveMessage, rawText: message, idempotencyKey: id, ...inputOptions,
        ...interrupt?.target,
        uiLocale: locale,
        ...(localFiles.length ? { localFiles: localFiles.map(({ name, size, path }) => ({ name, size, path })) } : {}),
        ...(parsed.kind === "command" && parsed.command.source !== "builtin" ? { commandKey: parsed.command.key, catalogRevision: catalog.revision } : {}),
        ...(materials.length ? { materials } : {}), ...(images.length ? { images: images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })) } : {}),
      });
      acknowledged = receipt;
      if (generation.current !== currentGeneration) return true;
      setRecords(current => mergeChatCommandViews(current, [{ ...local, commandId: receipt.commandId, targetSessionId: sid, status: receipt.status, local: false }]));
      initial.onAccepted();
      if (needsModelStream && !modelStreamReady) void initial.connectModelEvents(sid).catch(() => {});
      void refresh().catch(() => {});
      return !interrupt || !["cancelled", "failed", "expired", "interrupted"].includes(receipt.status);
    } catch (error) {
      if (generation.current === currentGeneration) {
        const ambiguous = error instanceof AgentCommandError && (error.status === 0 || error.status >= 500);
        setRecords(current => current.map(record => record.idempotencyKey === id && record.local ? { ...record, status: ambiguous ? "interrupted" : "failed", errorMessage: error instanceof AgentCommandError && error.code ? t(`chatCommands.error.${error.code}`) : error instanceof Error ? error.message : String(error) } : record));
        void refresh().catch(() => {});
      }
      throw error;
    } finally {
      interrupt?.finish(acknowledged);
      submitting.current.delete(id);
    }
  }, [refresh, t, locale]);

  const cancel = useCallback(async (record: ChatCommandView) => {
    await sendAgentCommand(record.targetSessionId, { type: "cancel_prompt_submission", idempotencyKey: record.idempotencyKey, ...(record.local ? {} : { promptCommandId: record.commandId }) });
    await refresh();
  }, [refresh]);

  const restore = useCallback(async (record: ChatCommandView) => {
    const local = (await readPendingPrompts(record.targetSessionId || latest.current.scope)).find(item => item.id === record.idempotencyKey);
    if (record.local && local) return local.draft;
    const response = await fetch(`/api/sessions/${encodeURIComponent(record.targetSessionId)}/submissions?commandId=${encodeURIComponent(record.commandId)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(t("chatCommands.restoreFailed"));
    return await response.json() as PendingPrompt["draft"];
  }, [t]);

  const queueAction = useCallback(async (record: ChatCommandView, action: "pause" | "resume" | "edit" | "steer" | "cancel", text?: string) => {
    const currentGeneration = generation.current;
    setStreamIntent({ sessionId: record.targetSessionId });
    const assertCurrentConversation = () => {
      if (generation.current !== currentGeneration || sessionRef.current !== record.targetSessionId) throw new Error("Queue resume cancelled");
    };
    try {
      const send = () => {
        if (action === "resume" || action === "steer") assertCurrentConversation();
        return sendAgentCommand<ChatCommandView>(record.targetSessionId, { type: "queued_input_action", commandId: record.commandId, expectedRevision: record.revision, action, ...(text !== undefined ? { text } : {}) });
      };
      let updated: ChatCommandView;
      if (action === "resume" || action === "steer") {
        assertCurrentConversation();
        if (latest.current.resumeQueuedInput) updated = await latest.current.resumeQueuedInput(record, async () => {
          const draft = await restore(record);
          assertCurrentConversation();
          return draft;
        }, send);
        else {
          const streamReady = await observeEventStreamNonBlocking(
            latest.current.connectModelEvents,
            record.targetSessionId,
            () => generation.current === currentGeneration && sessionRef.current === record.targetSessionId,
          );
          assertCurrentConversation();
          updated = await send();
          if (!streamReady && generation.current === currentGeneration && sessionRef.current === record.targetSessionId) {
            void latest.current.connectModelEvents(record.targetSessionId).catch(() => {});
          }
        }
      } else updated = await send();
      if (action === "cancel" && updated.status === "cancelled") await dismissPendingPrompt(record.idempotencyKey);
      if (sessionRef.current === record.targetSessionId) setRecords(current => mergeChatCommandViews(current, [updated]));
      return updated;
    } catch (error) {
      void refresh().catch(() => {});
      throw new Error(error instanceof AgentCommandError && error.code ? t(`chatCommands.error.${error.code}`) : error instanceof Error ? error.message : String(error));
    }
  }, [refresh, restore, t]);

  const edit = useCallback(async (record: ChatCommandView) => {
    const paused = record.queuePaused ? record : await queueAction(record, "pause");
    try {
      const draft = await restore(paused);
      const saved = await hydrateDraft("queue-edit:" + record.commandId);
      return saved?.value ?? (paused.operation?.steps[0]?.status === "completed" && paused.operation.afterPrompt
        ? paused.operation.afterPrompt : draft.value);
    } catch (error) {
      // Undo only the pause owned by this attempt. A restored paused item stays paused.
      if (!record.queuePaused) {
        try { await queueAction(paused, "resume"); }
        catch (resumeError) { throw new Error(t("chatCommands.editRecoveryFailed", { error: String(error), resumeError: String(resumeError) })); }
      }
      throw error;
    }
  }, [queueAction, restore, t]);

  const copy = useCallback(async (record: ChatCommandView) => {
    const action = record.operation?.result?.clientAction;
    if (!action) return;
    const payload = await sendAgentCommand<{ text: string }>(record.targetSessionId, { type: "read_command_client_action", commandId: record.commandId, requestId: action.id });
    await navigator.clipboard.writeText(payload.text);
    await sendAgentCommand(record.targetSessionId, { type: "confirm_command_client_action", commandId: record.commandId, requestId: action.id, success: true });
    await refresh();
  }, [refresh]);

  const sessionTaskTimings = useMemo(() => taskTimings.filter(record => record.taskTiming.sessionId === sessionId), [taskTimings, sessionId]);
  return { records, taskTiming: taskTiming?.sessionId === sessionId ? taskTiming : null, taskTimings: sessionTaskTimings, connectionError, submit, cancel, restore, queueAction, edit, copy, loadMore: nextOffset === null ? null : () => refresh(nextOffset) };
}
