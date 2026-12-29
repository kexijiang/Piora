"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type Ref } from "react";
import { clearDraft, deferDraftPersistence, getDraft, hydrateDraft, setDraft, type ChatDraft, type ChatDraftImage } from "@/lib/draft-store";
import { confirmPendingPrompts, dismissPendingPrompt, dismissPendingPrompts, PROMPT_RECOVERY_CONFIRMED_EVENT, readPendingPrompts, savePendingPrompt, type PendingPrompt } from "@/lib/prompt-recovery";
import { AttachmentLimitError, planSelectedFiles, prepareSelectedFiles } from "@/lib/file-attachments";
import { attachmentsFit, ATTACHMENT_LIMITS } from "@/lib/prompt-input-policy";
import { useFileReservations } from "./chat-input/useFileReservations";
import { getBase64DecodedByteLength, MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES, MAX_ATTACHED_IMAGE_TOTAL_BYTES } from "@/lib/image-attachments";
import { adjustRoomMentions } from "@/lib/room-composer";
import { ROOM_SLASH_COMMANDS, type RoomSlashCommandMeta, type RoomSlashCommandName } from "@/lib/rooms/slash-commands";
import { matchesSendShortcut, isPlainEnter } from "@/lib/send-shortcut";
import type { CollaborationRoom, RoomMember, RoomMessage, RoomSubmission } from "@/lib/room-types";
import type { RoomSubmissionInput } from "@/lib/room-submissions";
import { useSendShortcut } from "@/hooks/useSendShortcut";
import { isRoomContextLimit } from "@/lib/rooms/context-errors";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { RoomPortrait } from "./RoomUi";
import { RoomSendHint } from "./room-team/RoomSendHint";
import { insertComposerNewline } from "./chat-input/insert-composer-newline";
import styles from "./RoomWorkspace.module.css";
import bar from "./RoomComposer.module.css";

export interface RoomComposerHandle {
  mention: (memberId: string, prompt?: string) => void;
  reply: (message: RoomMessage, mode?: "inline" | "thread") => void;
}

const isConfirmed = (response: RoomSubmission) => response.status === "delivered" || response.status === "queued";
const hasDraftPayload = (draft: ChatDraft) => Boolean(draft.value.trim() || draft.files.length || draft.images?.length);
const isStopOnlyDraft = (draft: ChatDraft) => draft.value.trim().toLowerCase() === "/stop" && !draft.files.length && !draft.images?.length;

function recoveryRecord(scope: string, draft: ChatDraft, actorSessionId: string): PendingPrompt {
  const id = crypto.randomUUID();
  return { id, scope, message: { role: "user", content: draft.value, timestamp: Date.now(), clientPromptId: id },
    draft: { ...draft, roomInput: { intent: "auto", mentions: [], ...draft.roomInput, sessionId: draft.roomInput?.sessionId ?? actorSessionId } } };
}

function resolveRecoverySessionId(
  record: PendingPrompt,
  actorSessionId: string,
  memberSessionIds: ReadonlySet<string>,
  submissions: readonly RoomSubmission[],
): { sessionId: string; bindingInvalid: boolean } {
  const savedSessionId = record.draft.roomInput?.sessionId;
  if (savedSessionId && memberSessionIds.has(savedSessionId)) return { sessionId: savedSessionId, bindingInvalid: false };
  const hasReceipt = submissions.some((item) => item.clientPromptId === record.id);
  if (!hasReceipt && memberSessionIds.has(actorSessionId)) return { sessionId: actorSessionId, bindingInvalid: false };
  return { sessionId: savedSessionId ?? actorSessionId, bindingInvalid: true };
}

function submissionInput(record: PendingPrompt, actorSessionId: string, memberSessionIds?: ReadonlySet<string>, submissions: readonly RoomSubmission[] = []): RoomSubmissionInput {
  const input = record.draft.roomInput;
  const sessionId = memberSessionIds
    ? resolveRecoverySessionId(record, actorSessionId, memberSessionIds, submissions).sessionId
    : (input?.sessionId ?? actorSessionId);
  const images = record.draft.images?.length
    ? record.draft.images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType }))
    : undefined;
  return { sessionId, clientPromptId: record.id, content: record.draft.value,
    intent: input?.intent ?? "auto", mentions: input?.mentions ?? [], replyTo: input?.reply?.id,
    ...(input?.reply && input.replyMode ? { replyMode: input.replyMode } : {}),
    attachments: record.draft.files.filter((file) => file.path).map((file) => ({ name: file.name, path: file.path! })),
    ...(images ? { images } : {}) };
}

function formatRoomError(reason: unknown, t: (key: string) => string): string {
  const raw = reason instanceof Error ? reason.message : String(reason);
  if (/Session is not authorized for this Room\.|TEAM_INVALID_CONTEXT|你不在这个群聊中。/.test(raw)) return t("roomUx.sessionNotAuthorized");
  return raw;
}

function isRecoveryDraft(draft: ChatDraft, record: PendingPrompt, actor: string): boolean {
  return JSON.stringify(submissionInput({ ...record, draft }, actor)) === JSON.stringify(submissionInput(record, actor))
    && JSON.stringify(draft.images) === JSON.stringify(record.draft.images);
}

function readImageFile(file: File, t: (key: string) => string): Promise<ChatDraftImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) { reject(new Error(t("roomUx.readImageError"))); return; }
      const mimeType = file.type || /^data:([^;]+);/u.exec(result)?.[1] || "image/png";
      resolve({ data: result.slice(comma + 1), mimeType });
    };
    reader.onerror = () => reject(new Error(t("roomUx.imageFailed")));
    reader.readAsDataURL(file);
  });
}

function selectAcceptedImages(
  existing: readonly ChatDraftImage[],
  incoming: readonly File[],
  t: (key: string, params?: Record<string, string | number>) => string,
): { accepted: File[]; error: string | null } {
  if (existing.length >= MAX_ATTACHED_IMAGES) {
    return { accepted: [], error: t("roomUx.imageLimitError", { max: MAX_ATTACHED_IMAGES }) };
  }
  let totalBytes = existing.reduce((sum, img) => sum + (getBase64DecodedByteLength(img.data) ?? 0), 0);
  const accepted: File[] = [];
  let error: string | null = null;
  for (const file of incoming) {
    if (!file.type.startsWith("image/")) continue;
    if (existing.length + accepted.length >= MAX_ATTACHED_IMAGES) {
      error = t("roomUx.imageLimitError", { max: MAX_ATTACHED_IMAGES });
      break;
    }
    if (file.size > MAX_ATTACHED_IMAGE_BYTES || totalBytes + file.size > MAX_ATTACHED_IMAGE_TOTAL_BYTES) {
      error = t("roomUx.imageTooLarge", { max: Math.round(MAX_ATTACHED_IMAGE_BYTES / (1024 * 1024)) });
      continue;
    }
    totalBytes += file.size;
    accepted.push(file);
  }
  return { accepted, error };
}

function RoomRecoveryBanner({
  recoverable, actorSessionId, memberSessionIds, submissions, receipts, actionDisabled, onRetry, onDismiss, t,
}: {
  recoverable: PendingPrompt[];
  actorSessionId: string;
  memberSessionIds: ReadonlySet<string>;
  submissions: readonly RoomSubmission[];
  receipts: ReadonlyMap<string, RoomSubmission>;
  actionDisabled: boolean;
  onRetry: (record: PendingPrompt) => void;
  onDismiss: (ids: readonly string[]) => void;
  t: (key: string) => string;
}) {
  if (!recoverable.length) return null;
  return <div className={styles.recoveryList}>
    {recoverable.length > 1 ? <div className={styles.recoveryHeader}>
      <button type="button" disabled={actionDisabled} onClick={() => onDismiss(recoverable.map((item) => item.id))}>{t("roomUx.dismissAllRecovery")}</button>
    </div> : null}
    {recoverable.map((record) => {
      const { bindingInvalid } = resolveRecoverySessionId(record, actorSessionId, memberSessionIds, submissions);
      const failure = receipts.get(record.id);
      const label = bindingInvalid ? "roomUx.recoveryBindingInvalid" : failure ? "roomUx.processingFailed" : "roomUx.recover";
      return <div key={record.id} className={styles.recoveryRow}>
        <span>
          <strong>{t(label)}</strong>
          <small>{record.draft.value.slice(0, 140)}</small>
          {failure?.error ? <small>{formatRoomError(failure.error, t)}</small> : null}
        </span>
        <div className={styles.recoveryActions}>
          {!bindingInvalid ? <button type="button" disabled={actionDisabled} onClick={() => onRetry(record)}>{t("roomUx.retrySend")}</button> : null}
          <button type="button" className={styles.iconButton} disabled={actionDisabled} aria-label={t("roomUx.dismissRecovery")} title={t("roomUx.dismissRecovery")} onClick={() => onDismiss([record.id])}><AliIcon name="close" size={12} /></button>
        </div>
      </div>;
    })}
  </div>;
}

function RoomReplyStrip({
  reply, intent, replyMode, onToggleMode, onClose, t,
}: {
  reply?: RoomMessage;
  intent: "auto" | "new_task" | "answer";
  replyMode?: "inline" | "thread";
  onToggleMode: () => void;
  onClose: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  if (!reply) return null;
  const effectiveMode = reply.threadRootId ? "thread" : (replyMode ?? "inline");
  const canToggleMode = !reply.threadRootId && intent !== "answer";
  return (
    <div className={styles.replyStrip}>
      <AliIcon name="messages" size={15} />
      <span>
        <strong>{t("roomUx.replying", { name: reply.author.name ?? t("roomUx.participant") })}</strong>
        <small>{reply.content.slice(0, 130)}</small>
      </span>
      {canToggleMode ? (
        <button
          type="button"
          className={styles.replyModeToggle}
          aria-pressed={effectiveMode === "thread"}
          onClick={onToggleMode}
        >
          {t(effectiveMode === "thread" ? "roomUx.replyThreadMode" : "roomUx.replyInlineMode")}
        </button>
      ) : null}
      <button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={onClose}>
        <AliIcon name="close" size={14} />
      </button>
    </div>
  );
}

function RoomComposerPopovers({
  slashCandidates, slashIndex, onSelectSlash,
  mentionCandidates, mentionIndex, onSelectMention, t,
}: {
  slashCandidates: readonly RoomSlashCommandMeta[];
  slashIndex: number;
  onSelectSlash: (command: RoomSlashCommandName) => void;
  mentionCandidates: Array<{ id: string; name: string; detail: string; member?: RoomMember }>;
  mentionIndex: number;
  onSelectMention: (id: string) => void;
  t: (key: string) => string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = slashCandidates[slashIndex]?.command ?? mentionCandidates[mentionIndex]?.id;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const option = menu?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!menu || !option) return;
    // Keep the caret in the composer and scroll only the list, never the chat.
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [selected, slashIndex, mentionIndex]);
  if (slashCandidates.length > 0) {
    return <div ref={menuRef} className={bar.mentionMenu} role="listbox" aria-label={t("roomUx.slashCommands")}>
      {slashCandidates.map((item, index) => (
        <button key={item.command} type="button" role="option" aria-selected={index === slashIndex} onMouseDown={(event) => event.preventDefault()} onClick={() => onSelectSlash(item.command)}>
          <span><strong>/{item.command} · {t(item.labelKey)}</strong><small>{t(item.hintKey)}</small></span>
        </button>
      ))}
    </div>;
  }
  if (mentionCandidates.length > 0) {
    return <div ref={menuRef} className={bar.mentionMenu} role="listbox" aria-label={t("roomUx.selectMember")}>
      {mentionCandidates.map((candidate, index) => (
        <button key={candidate.id} type="button" role="option" aria-selected={index === mentionIndex} onMouseDown={(event) => event.preventDefault()} onClick={() => onSelectMention(candidate.id)}>
          {candidate.member
            ? <RoomPortrait member={candidate.member} name={candidate.name} stacked />
            : <span className={bar.everyone}><AliIcon name="group-chat" size={18} /></span>}
          <span><strong title={candidate.name}>{candidate.name}</strong><small>{candidate.detail}</small></span>
        </button>
      ))}
    </div>;
  }
  return null;
}

function useRoomUploads(scope: string) {
  const [imageBatches, setImageBatches] = useState(0);
  const { reserve, busy, isPending } = useFileReservations(scope);
  return { reserve, isPending, uploading: busy || imageBatches > 0, setImageBatches };
}

export function RoomComposer({ room, actorSessionId, submissions, checkingSubmissions = false, canStop = false, stopping = false, onStop, onManageContext, onSubmit, handleRef }: {
  room: CollaborationRoom; actorSessionId: string; submissions: RoomSubmission[]; checkingSubmissions?: boolean;
  canStop?: boolean; stopping?: boolean; onStop?: () => void; onManageContext?: () => void;
  onSubmit: (input: RoomSubmissionInput) => Promise<RoomSubmission>; handleRef?: Ref<RoomComposerHandle>;
}) {
  const { t } = useI18n();
  const { shortcut, newlineShortcut } = useSendShortcut();
  const hintId = useId();
  const scope = `room:${room.id}`;
  const [draft, updateDraft] = useState<ChatDraft>(() => getDraft(scope) ?? { value: "", images: [], files: [] });
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const { reserve, isPending, uploading, setImageBatches } = useRoomUploads(scope);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RoomSubmission | null>(null);
  const [pending, setPending] = useState<PendingPrompt[]>([]);
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = useRef(draft);
  const currentScope = useRef(scope);
  useLayoutEffect(() => {
    currentScope.current = scope;
    return () => { currentScope.current = ""; };
  }, [scope]);
  const revision = useRef(0);
  const sending = useRef(false);
  const composing = useRef(false);
  const compositionEnded = useRef(0);
  const roomInput = draft.roomInput ?? { intent: "auto" as const, mentions: [] };
  const commit = (next: ChatDraft) => { current.current = next; revision.current++; updateDraft(next); setDraft(scope, next); };
  const focus = () => window.requestAnimationFrame(() => textarea.current?.focus());

  useEffect(() => {
    let disposed = false;
    const version = revision.current;
    void hydrateDraft(scope).then((saved) => {
      if (!disposed && revision.current === version && saved) { current.current = saved; updateDraft(saved); }
    }).catch((reason) => { if (!disposed) setError(formatRoomError(reason, t)); });
    void readPendingPrompts(scope).then((records) => { if (!disposed) setPending(records); }).catch((reason) => { if (!disposed) setError(formatRoomError(reason, t)); });
    const onConfirmed = (event: Event) => {
      const ids = (event as CustomEvent<unknown>).detail;
      if (!Array.isArray(ids) || !ids.length) return;
      const settled = new Set(ids.filter((item): item is string => typeof item === "string"));
      if (settled.size) setPending((previous) => previous.filter((item) => !settled.has(item.id)));
    };
    window.addEventListener(PROMPT_RECOVERY_CONFIRMED_EVENT, onConfirmed);
    return () => { disposed = true; window.removeEventListener(PROMPT_RECOVERY_CONFIRMED_EVENT, onConfirmed); };
  }, [scope, t]);

  useEffect(() => {
    const ids = new Set(submissions.filter(isConfirmed).map((item) => item.clientPromptId));
    const confirmed = pending.filter((item) => ids.has(item.id)).map((item) => item.id);
    if (!confirmed.length) return;
    let disposed = false;
    void confirmPendingPrompts(confirmed).then(() => { if (!disposed) setPending((previous) => previous.filter((item) => !ids.has(item.id))); }).catch((reason) => { if (!disposed) setError(formatRoomError(reason, t)); });
    return () => { disposed = true; };
  }, [submissions, pending, t]);

  const insertMention = (memberId: string, prompt?: string) => {
    const selected = room.members.find((member) => member.memberId === memberId);
    const name = selected?.profile.name ?? t("roomUx.all");
    const before = current.current;
    const range = query ?? { start: textarea.current?.selectionStart ?? before.value.length, end: textarea.current?.selectionEnd ?? before.value.length };
    const prefix = before.value.slice(0, range.start);
    const spacing = prefix.length && !/\s$/u.test(prefix) ? " " : "";
    const token = `@${name}`;
    const replacement = `${spacing}${token} ${prompt ?? ""}`;
    const value = prefix + replacement + before.value.slice(range.end);
    const start = prefix.length + spacing.length;
    const mentions = adjustRoomMentions(before.value, value, before.roomInput?.mentions ?? []);
    if (selected) mentions.push({ memberId, start, end: start + token.length });
    commit({ ...before, value, roomInput: { ...before.roomInput, intent: "auto", mentions } });
    setQuery(null);
    setSlashQuery(null);
    window.requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(prefix.length + replacement.length, prefix.length + replacement.length); });
  };

  const selectSlashCommand = (command: RoomSlashCommandName) => {
    setSlashQuery(null);
    if (command === "stop") {
      commit({ ...current.current, value: "", roomInput: { ...roomInput, mentions: [] } });
      onStop?.();
      focus();
      return;
    }
    const meta = ROOM_SLASH_COMMANDS.find((item) => item.command === command);
    if (!meta) return;
    commit({ ...current.current, value: meta.usage, roomInput: { ...roomInput, intent: "auto", mentions: [] } });
    window.requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(meta.usage.length, meta.usage.length); });
  };

  useImperativeHandle(handleRef, () => ({
    mention: insertMention,
    reply(message, mode) {
      const isQuestion = message.kind === "question" || message.correlationId?.includes(":question:");
      const replyMode = message.threadRootId ? "thread" : (mode ?? "inline");
      commit({
        ...current.current,
        roomInput: {
          intent: isQuestion ? "answer" : "auto",
          mentions: current.current.roomInput?.mentions ?? [],
          reply: message,
          replyMode,
        },
      });
      focus();
    },
  }));

  const syncQuery = (value: string, caret: number) => {
    const beforeCaret = value.slice(0, caret);
    const slashMatch = /^\/([a-z]*)$/iu.exec(beforeCaret);
    if (slashMatch && caret === value.length) {
      setSlashQuery(slashMatch[1]!.toLowerCase());
      setSlashIndex(0);
      setQuery(null);
      return;
    }
    setSlashQuery(null);
    const match = /(?:^|\s)@([^@\n]*)$/u.exec(beforeCaret);
    setQuery(match ? { start: caret - match[1].length - 1, end: caret, text: match[1] } : null);
    setMentionIndex(0);
  };

  const mentionCandidates = query
    ? [
      { id: "all", name: t("roomUx.all"), detail: t("roomUx.allHint"), member: undefined },
      ...room.members.map((member) => ({ id: member.memberId, name: member.profile.name, detail: t(`roomUx.${member.profile.role === "coordinator" ? "lead" : member.profile.role}`), member })),
    ].filter((candidate) => !query.text || candidate.name.toLocaleLowerCase().includes(query.text.toLocaleLowerCase()))
    : [];

  const slashCandidates = slashQuery !== null
    ? ROOM_SLASH_COMMANDS.filter((item) => !slashQuery || item.command.startsWith(slashQuery))
    : [];

  const memberSessionIds = new Set(room.members.map((member) => member.binding.sessionId));

  const addImageFiles = async (imageFiles: File[]) => {
    const { accepted, error: validationError } = selectAcceptedImages(current.current.images ?? [], imageFiles, t);
    if (validationError) setError(validationError);
    if (!accepted.length) return;
    const key = scope;
    setImageBatches(count => count + 1);
    try {
      const encoded = await Promise.all(accepted.map(file => readImageFile(file, t)));
      if (currentScope.current !== key) return;
      const latest = current.current;
      commit({ ...latest, images: [...(latest.images ?? []), ...encoded].slice(0, MAX_ATTACHED_IMAGES) });
    } catch (reason) {
      if (currentScope.current === key) setError(formatRoomError(reason, t));
    } finally {
      if (currentScope.current === key) setImageBatches(count => count - 1);
    }
  };

  const attachIncomingFiles = async (files: File[]) => {
    if (!files.length) return;
    const images = files.filter((file) => file.type.startsWith("image/"));
    const nonImages = files.filter((file) => !file.type.startsWith("image/"));
    const key = scope;
    setError(null);
    if (images.length) void addImageFiles(images);
    if (!nonImages.length) return;
    const cwd = room.members.find(member => member.binding.sessionId === actorSessionId)?.binding.cwd ?? room.projectRoot;
    const selection = planSelectedFiles(nonImages, file => file.name, cwd);
    const release = reserve(current.current.files, selection);
    if (!release) { setError(t("chat.attachmentLimits", ATTACHMENT_LIMITS)); return; }
    try {
      const saved = await prepareSelectedFiles(selection);
      if (currentScope.current === key) {
        const next = [...current.current.files, ...saved];
        if (!attachmentsFit(next)) throw new AttachmentLimitError();
        commit({ ...current.current, files: next });
      } else {
        const origin = getDraft(key) ?? { value: "", files: [], images: [] };
        const next = [...origin.files, ...saved];
        if (attachmentsFit(next)) setDraft(key, { ...origin, files: next });
      }
    } catch (reason) {
      if (currentScope.current === key) setError(reason instanceof AttachmentLimitError
        ? t("chat.attachmentLimits", ATTACHMENT_LIMITS) : formatRoomError(reason, t));
    } finally {
      release();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) files.push(...Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file)));
    if (!files.length) return;
    event.preventDefault();
    void attachIncomingFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    void attachIncomingFiles(files);
  };

  const dismissRecoveries = async (ids: readonly string[]) => {
    if (!ids.length || sending.current || dismissing) return;
    const key = scope;
    setDismissing(true);
    setError(null);
    try {
      if (ids.length === 1) await dismissPendingPrompt(ids[0]);
      else await dismissPendingPrompts(ids);
      if (currentScope.current !== key) return;
      const removed = new Set(ids);
      setPending((previous) => previous.filter((item) => !removed.has(item.id)));
    } catch (reason) {
      if (currentScope.current === key) setError(formatRoomError(reason, t));
    } finally {
      if (currentScope.current === key) setDismissing(false);
    }
  };

  const deliverPendingRecord = async (record: PendingPrompt, original: ChatDraft, version: number, isRetry: boolean) => {
    const key = scope;
    const release = deferDraftPersistence(key);
    let clearedAt: number | undefined;
    try {
      await savePendingPrompt(record);
      if (currentScope.current !== key) return;
      setPending((previous) => [...previous.filter((item) => item.id !== record.id), record]);
      if (revision.current === version && (!isRetry || isRecoveryDraft(current.current, record, actorSessionId))) {
        commit({ value: "", images: [], files: [] }); clearDraft(key); clearedAt = revision.current;
      }
      release(); setQuery(null); setSlashQuery(null);
      const response = await onSubmit(submissionInput(record, actorSessionId, memberSessionIds, submissions));
      if (response.status === "error") throw new Error(response.error ?? t("roomUx.failed"));
      if (isConfirmed(response)) {
        await confirmPendingPrompts([record.id]);
        if (currentScope.current === key) setPending((previous) => previous.filter((item) => item.id !== record.id));
      }
      if (currentScope.current === key) setReceipt(response);
    } catch (reason) {
      if (currentScope.current !== key) return;
      if (clearedAt !== undefined && revision.current === clearedAt && !hasDraftPayload(current.current)) commit(original);
      setError(formatRoomError(reason, t));
    } finally {
      release();
    }
  };

  const send = async (recovery?: PendingPrompt) => {
    if (sending.current || uploading || isPending() || dismissing) return;
    const original = recovery?.draft ?? current.current;
    if (!hasDraftPayload(original)) return;
    if (!attachmentsFit(original.files)) { setError(t("chat.attachmentLimits", ATTACHMENT_LIMITS)); return; }
    if (original.files.some(file => !file.path)) { setError(t("chat.attachmentMissingPath")); return; }
    if (!recovery && isStopOnlyDraft(original) && onStop) {
      commit({ value: "", images: [], files: [] }); clearDraft(scope); setSlashQuery(null); onStop(); focus();
      return;
    }
    const key = scope;
    const version = revision.current;
    const record = recovery ?? recoveryRecord(key, original, actorSessionId);
    sending.current = true; setSendingId(record.id); setError(null); setReceipt(null);
    try {
      await deliverPendingRecord(record, original, version, Boolean(recovery));
    } finally {
      sending.current = false;
      if (currentScope.current === key) { setSendingId(null); focus(); }
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (slashCandidates.length) {
      if (["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); setSlashIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + slashCandidates.length) % slashCandidates.length); return true; }
      if (event.key === "Tab" || isPlainEnter(event)) { event.preventDefault(); selectSlashCommand((slashCandidates[slashIndex] ?? slashCandidates[0]!).command); return true; }
      if (event.key === "Escape") { event.preventDefault(); setSlashQuery(null); return true; }
    }
    if (mentionCandidates.length) {
      if (["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); setMentionIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + mentionCandidates.length) % mentionCandidates.length); return true; }
      if (event.key === "Tab" || isPlainEnter(event)) { event.preventDefault(); insertMention((mentionCandidates[mentionIndex] ?? mentionCandidates[0]!).id); return true; }
      if (event.key === "Escape") { event.preventDefault(); setQuery(null); return true; }
    }
    return false;
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229 || event.timeStamp - compositionEnded.current < 80) return;
    if (handleMenuKeyDown(event)) return;
    if (matchesSendShortcut(event, newlineShortcut)) {
      event.preventDefault();
      const { value, caret } = insertComposerNewline(event.currentTarget);
      commit({ ...current.current, value, roomInput: { ...roomInput, mentions: adjustRoomMentions(current.current.value, value, roomInput.mentions) } });
      syncQuery(value, caret);
      return;
    }
    if (matchesSendShortcut(event, shortcut)) { event.preventDefault(); if (!event.repeat) void send(); return; }
    if (event.key === "Enter") event.preventDefault();
  };

  const receipts = new Map(submissions.map((item) => [item.clientPromptId, item]));
  const recoverable = pending.filter((record) => {
    const saved = receipts.get(record.id);
    return record.id !== sendingId && (saved ? saved.status === "error" : !checkingSubmissions);
  });
  const latestReceipt = receipt && (receipts.get(receipt.clientPromptId) ?? receipt);
  const busy = sendingId !== null;
  const actionDisabled = busy || dismissing;
  return <div className={`${styles.composerWrap} room-workspace-composer`}>
    {onManageContext && (isRoomContextLimit(error ?? "") || recoverable.some(item => isRoomContextLimit(receipts.get(item.id)?.error ?? ""))) &&
      <div className={styles.contextAlert} role="status">
        <span>{t("roomUx.contextLimit")}</span>
        <button type="button" className={styles.textButton} onClick={onManageContext}>{t("roomUx.manageContext")}</button>
      </div>}
    <RoomRecoveryBanner
      recoverable={recoverable}
      actorSessionId={actorSessionId}
      memberSessionIds={memberSessionIds}
      submissions={submissions}
      receipts={receipts}
      actionDisabled={actionDisabled}
      onRetry={(record) => { void send(record); }}
      onDismiss={(ids) => { void dismissRecoveries(ids); }}
      t={t}
    />
    {error ? <div className={styles.error} role="alert">{error}</div> : null}
    <div className={bar.composer} onDragOver={(event) => { if (event.dataTransfer?.types?.includes("Files")) event.preventDefault(); }} onDrop={handleDrop}>
      <RoomReplyStrip
        reply={roomInput.reply}
        intent={roomInput.intent}
        replyMode={roomInput.replyMode}
        onToggleMode={() => commit({
          ...draft,
          roomInput: {
            ...roomInput,
            replyMode: (roomInput.replyMode ?? "inline") === "thread" ? "inline" : "thread",
          },
        })}
        onClose={() => commit({ ...draft, roomInput: { intent: "auto", mentions: roomInput.mentions } })}
        t={t}
      />
      {roomInput.intent === "new_task" ? <div className={styles.intentStrip}><AliIcon name="plus" size={14} /><span>{t("roomUx.newTaskHint")}</span><button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={() => commit({ ...draft, roomInput: { ...roomInput, intent: "auto" } })}><AliIcon name="close" size={14} /></button></div> : null}
      {draft.images?.length ? <div className={styles.imageStrip}>{draft.images.map((image, index) => (
        <span key={`${index}:${image.mimeType}:${image.data.slice(0, 24)}`} className={styles.imageThumb}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`data:${image.mimeType};base64,${image.data}`} alt="" />
          <button type="button" aria-label={`${t("roomUx.removeImage")} ${index + 1}`} onClick={() => commit({ ...draft, images: draft.images.filter((_, item) => item !== index) })}><AliIcon name="close" size={11} /></button>
        </span>
      ))}</div> : null}
      {draft.files.length ? <div className={styles.attachments}>{draft.files.map((file, index) => <span key={`${file.path}:${index}`}><AliIcon name="file" size={14} />{file.name}<button type="button" className={styles.iconButton} aria-label={`${t("roomUx.removeAttachment")} ${file.name}`} onClick={() => { setError(null); commit({ ...current.current, files: current.current.files.filter((_, item) => item !== index) }); }}><AliIcon name="close" size={12} /></button></span>)}</div> : null}
      <RoomComposerPopovers
        slashCandidates={slashCandidates}
        slashIndex={slashIndex}
        onSelectSlash={selectSlashCommand}
        mentionCandidates={mentionCandidates}
        mentionIndex={mentionIndex}
        onSelectMention={insertMention}
        t={t}
      />
      <div className={bar.editorRow}>
        <button type="button" className={bar.tool} aria-label={t("roomUx.attach")} title={t("roomUx.attach")} disabled={uploading} onClick={() => fileInput.current?.click()}>
          <AliIcon name="plus" size={21} />
        </button>
        <textarea ref={textarea} value={draft.value} rows={1} aria-label={t("roomUx.placeholder")} placeholder={t(roomInput.intent === "answer" ? "roomUx.answerPlaceholder" : "roomUx.placeholder")}
          onChange={(event) => { const value = event.target.value; commit({ ...current.current, value, roomInput: { ...roomInput, mentions: adjustRoomMentions(current.current.value, value, roomInput.mentions) } }); syncQuery(value, event.target.selectionStart); }}
          onClick={(event) => syncQuery(event.currentTarget.value, event.currentTarget.selectionStart)}
          onPaste={handlePaste}
          onKeyDown={keyDown}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={(event) => { composing.current = false; compositionEnded.current = event.timeStamp; }} />
        <div id={hintId} className={bar.sendFeedback}>
          <RoomSendHint sending={busy} receipt={latestReceipt} shortcut={shortcut} newlineShortcut={newlineShortcut} />
        </div>
        {room.coordination.mode === "team" ? (
          <button type="button" className={bar.tool} aria-label={t("roomUx.newTask")} aria-pressed={roomInput.intent === "new_task"} title={t("roomUx.newTaskHint")} onClick={() => { commit({ ...draft, roomInput: { intent: "new_task", mentions: roomInput.mentions } }); focus(); }}>
            <AliIcon name="list-check" size={18} />
            <span>{t("roomUx.newTask")}</span>
          </button>
        ) : null}
        <button type="button" className={bar.tool} aria-label={t("roomUx.selectMember")} title={t("roomUx.selectMember")} aria-haspopup="listbox" aria-expanded={mentionCandidates.length > 0}
          onClick={() => { const caret = textarea.current?.selectionStart ?? draft.value.length; setQuery({ start: caret, end: caret, text: "" }); setSlashQuery(null); setMentionIndex(0); focus(); }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0m0-4v6c0 4 6 1 6-2a10 10 0 1 0-4 8" />
          </svg>
        </button>
        {canStop && onStop ? (
          <button type="button" className={`${bar.tool} ${bar.stop}`} disabled={stopping} aria-label={t("roomUx.stopReplies")} title={t("roomUx.stopReplies")} onClick={onStop}>
            <AliIcon name="stop" size={13} />
            <span>{t("roomUx.stop")}</span>
          </button>
        ) : null}
        <button type="button" className={bar.sendButton} aria-label={t("roomUx.send")} aria-describedby={hintId} disabled={busy || uploading || !hasDraftPayload(draft)} onClick={() => void send()}>
          <AliIcon name="arrowup" size={22} strokeWidth={2.2} />
        </button>
      </div>
      <input ref={fileInput} type="file" hidden multiple onChange={(event) => {
        const files = Array.from(event.target.files ?? []); event.target.value = "";
        void attachIncomingFiles(files);
      }} />
    </div>
  </div>;
}
