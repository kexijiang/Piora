"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref, type KeyboardEvent } from "react";
import { clearDraft, deferDraftPersistence, getDraft, hydrateDraft, setDraft, type ChatDraft } from "@/lib/draft-store";
import { confirmPendingPrompts, dismissPendingPrompt, dismissPendingPrompts, PROMPT_RECOVERY_CONFIRMED_EVENT, readPendingPrompts, savePendingPrompt, type PendingPrompt } from "@/lib/prompt-recovery";
import { storeBrowserFiles } from "@/lib/file-attachments";
import { adjustRoomMentions } from "@/lib/room-composer";
import { matchesSendShortcut, isPlainEnter } from "@/lib/send-shortcut";
import type { CollaborationRoom, RoomMessage, RoomSubmission } from "@/lib/room-types";
import type { RoomSubmissionInput } from "@/lib/room-submissions";
import { useSendShortcut } from "@/hooks/useSendShortcut";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { RoomAvatar } from "./RoomUi";
import { RoomSendHint } from "./room-team/RoomSendHint";
import styles from "./RoomWorkspace.module.css";

export interface RoomComposerHandle {
  mention: (memberId: string, prompt?: string) => void;
  reply: (message: RoomMessage) => void;
}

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
  if (savedSessionId && memberSessionIds.has(savedSessionId)) {
    return { sessionId: savedSessionId, bindingInvalid: false };
  }
  const hasReceipt = submissions.some((item) => item.clientPromptId === record.id);
  if (!hasReceipt && memberSessionIds.has(actorSessionId)) {
    return { sessionId: actorSessionId, bindingInvalid: false };
  }
  return { sessionId: savedSessionId ?? actorSessionId, bindingInvalid: true };
}

function submissionInput(record: PendingPrompt, actorSessionId: string, memberSessionIds?: ReadonlySet<string>, submissions: readonly RoomSubmission[] = []): RoomSubmissionInput {
  const input = record.draft.roomInput;
  const sessionId = memberSessionIds
    ? resolveRecoverySessionId(record, actorSessionId, memberSessionIds, submissions).sessionId
    : (input?.sessionId ?? actorSessionId);
  return { sessionId, clientPromptId: record.id, content: record.draft.value,
    intent: input?.intent ?? "auto", mentions: input?.mentions ?? [], replyTo: input?.reply?.id,
    attachments: record.draft.files.filter((file) => file.path).map((file) => ({ name: file.name, path: file.path! })) };
}

function formatRoomError(reason: unknown, t: (key: string) => string): string {
  const raw = reason instanceof Error ? reason.message : String(reason);
  if (/Session is not authorized for this Room\.|TEAM_INVALID_CONTEXT|你不在这个群聊中。/.test(raw)) {
    return t("roomUx.sessionNotAuthorized");
  }
  return raw;
}

const isConfirmed = (response: RoomSubmission) => response.status === "delivered" || response.status === "queued";

function isRecoveryDraft(draft: ChatDraft, record: PendingPrompt, actor: string): boolean {
  return JSON.stringify(submissionInput({ ...record, draft }, actor)) === JSON.stringify(submissionInput(record, actor))
    && JSON.stringify(draft.images) === JSON.stringify(record.draft.images);
}

export function RoomComposer({ room, actorSessionId, submissions, checkingSubmissions = false, onSubmit, handleRef }: {
  room: CollaborationRoom; actorSessionId: string; submissions: RoomSubmission[]; checkingSubmissions?: boolean;
  onSubmit: (input: RoomSubmissionInput) => Promise<RoomSubmission>; handleRef?: Ref<RoomComposerHandle>;
}) {
  const { t } = useI18n();
  const { shortcut, newlineShortcut } = useSendShortcut();
  const scope = `room:${room.id}`;
  const [draft, updateDraft] = useState<ChatDraft>(() => getDraft(scope) ?? { value: "", images: [], files: [] });
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RoomSubmission | null>(null);
  const [pending, setPending] = useState<PendingPrompt[]>([]);
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = useRef(draft);
  const currentScope = useRef(scope);
  currentScope.current = scope;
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
    window.requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(prefix.length + replacement.length, prefix.length + replacement.length); });
  };

  useImperativeHandle(handleRef, () => ({
    mention: insertMention,
    reply(message) {
      commit({ ...current.current, roomInput: { intent: message.kind === "question" || message.correlationId?.includes(":question:") ? "answer" : "auto", mentions: current.current.roomInput?.mentions ?? [], reply: message } });
      focus();
    },
  }));

  const syncQuery = (value: string, caret: number) => {
    const match = /(?:^|\s)@([^@\n]*)$/u.exec(value.slice(0, caret));
    setQuery(match ? { start: caret - match[1].length - 1, end: caret, text: match[1] } : null);
    setMentionIndex(0);
  };
  const candidates = [
    { id: "all", name: t("roomUx.all"), detail: t("roomUx.allHint"), member: undefined },
    ...room.members.map((member) => ({ id: member.memberId, name: member.profile.name, detail: t(`roomUx.${member.profile.role === "coordinator" ? "lead" : member.profile.role}`), member })),
  ].filter((candidate) => !query?.text || candidate.name.toLocaleLowerCase().includes(query.text.toLocaleLowerCase()));

  const memberSessionIds = new Set(room.members.map((member) => member.binding.sessionId));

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

  const send = async (recovery?: PendingPrompt) => {
    if (sending.current || uploading || dismissing) return;
    const original = recovery?.draft ?? current.current;
    if (!original.value.trim() && !original.files.length) return;
    const key = scope;
    const version = revision.current;
    const record = recovery ?? recoveryRecord(key, original, actorSessionId);
    const id = record.id;
    sending.current = true; setSendingId(id); setError(null); setReceipt(null);
    const release = deferDraftPersistence(key);
    let clearedAt: number | undefined;
    try {
      await savePendingPrompt(record);
      if (currentScope.current !== key) return;
      setPending((previous) => [...previous.filter((item) => item.id !== id), record]);
      if (revision.current === version && (!recovery || isRecoveryDraft(current.current, recovery, actorSessionId))) {
        commit({ value: "", images: [], files: [] }); clearDraft(key); clearedAt = revision.current;
      }
      release(); setQuery(null);
      const input = submissionInput(record, actorSessionId, memberSessionIds, submissions);
      const response = await onSubmit(input);
      if (response.status === "error") throw new Error(response.error ?? t("roomUx.failed"));
      const confirmed = isConfirmed(response);
      if (confirmed) await confirmPendingPrompts([id]);
      if (currentScope.current !== key) return;
      if (confirmed) setPending((previous) => previous.filter((item) => item.id !== id));
      setReceipt(response);
    } catch (reason) {
      if (currentScope.current !== key) return;
      if (clearedAt !== undefined && revision.current === clearedAt && !current.current.value && !current.current.files.length) commit(original);
      setError(formatRoomError(reason, t));
    } finally {
      release(); sending.current = false;
      if (currentScope.current === key) { setSendingId(null); focus(); }
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229 || event.timeStamp - compositionEnded.current < 80) return;
    if (query && candidates.length) {
      if (["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); setMentionIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length); return; }
      if (event.key === "Tab" || isPlainEnter(event)) { event.preventDefault(); insertMention(candidates[mentionIndex]?.id ?? candidates[0].id); return; }
      if (event.key === "Escape") { event.preventDefault(); setQuery(null); return; }
    }
    if (matchesSendShortcut(event, newlineShortcut)) {
      event.preventDefault();
      const element = event.currentTarget;
      const start = element.selectionStart;
      const value = element.value.slice(0, start) + "\n" + element.value.slice(element.selectionEnd);
      commit({ ...current.current, value, roomInput: { ...roomInput, mentions: adjustRoomMentions(current.current.value, value, roomInput.mentions) } });
      syncQuery(value, start + 1);
      window.requestAnimationFrame(() => element.setSelectionRange(start + 1, start + 1));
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
    {recoverable.length ? <div className={styles.recoveryList}>
      {recoverable.length > 1 ? <div className={styles.recoveryHeader}>
        <button type="button" disabled={actionDisabled} onClick={() => void dismissRecoveries(recoverable.map((item) => item.id))}>{t("roomUx.dismissAllRecovery")}</button>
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
            {!bindingInvalid ? <button type="button" disabled={actionDisabled} onClick={() => void send(record)}>{t("roomUx.retrySend")}</button> : null}
            <button type="button" className={styles.iconButton} disabled={actionDisabled} aria-label={t("roomUx.dismissRecovery")} title={t("roomUx.dismissRecovery")} onClick={() => void dismissRecoveries([record.id])}><AliIcon name="close" size={12} /></button>
          </div>
        </div>;
      })}
    </div> : null}
    {error ? <div className={styles.error} role="alert">{error}</div> : null}
    <div className={styles.composer}>
      {roomInput.reply ? <div className={styles.replyStrip}><AliIcon name="messages" size={15} /><span><strong>{t("roomUx.replying", { name: roomInput.reply.author.name ?? t("roomUx.participant") })}</strong><small>{roomInput.reply.content.slice(0, 130)}</small></span><button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={() => commit({ ...draft, roomInput: { intent: "auto", mentions: roomInput.mentions } })}><AliIcon name="close" size={14} /></button></div> : null}
      {roomInput.intent === "new_task" ? <div className={styles.intentStrip}><AliIcon name="plus" size={14} /><span>{t("roomUx.newTaskHint")}</span><button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={() => commit({ ...draft, roomInput: { ...roomInput, intent: "auto" } })}><AliIcon name="close" size={14} /></button></div> : null}
      {draft.files.length ? <div className={styles.attachments}>{draft.files.map((file, index) => <span key={`${file.path}:${index}`}><AliIcon name="file" size={14} />{file.name}<button type="button" className={styles.iconButton} aria-label={`${t("roomUx.removeAttachment")} ${file.name}`} onClick={() => commit({ ...draft, files: draft.files.filter((_, item) => item !== index) })}><AliIcon name="close" size={12} /></button></span>)}</div> : null}
      <textarea ref={textarea} value={draft.value} rows={2} aria-label={t("roomUx.placeholder")} placeholder={t(roomInput.intent === "answer" ? "roomUx.answerPlaceholder" : "roomUx.placeholder")}
        onChange={(event) => { const value = event.target.value; commit({ ...current.current, value, roomInput: { ...roomInput, mentions: adjustRoomMentions(current.current.value, value, roomInput.mentions) } }); syncQuery(value, event.target.selectionStart); }}
        onClick={(event) => syncQuery(event.currentTarget.value, event.currentTarget.selectionStart)} onKeyDown={keyDown}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={(event) => { composing.current = false; compositionEnded.current = event.timeStamp; }} />
      {query && candidates.length ? <div className={styles.mentionMenu} role="listbox" aria-label={t("roomUx.selectMember")}>{candidates.map((candidate, index) => <button key={candidate.id} type="button" role="option" aria-selected={index === mentionIndex} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention(candidate.id)}><RoomAvatar member={candidate.member} name={candidate.name} small /><span><strong>{candidate.name}</strong><small>{candidate.detail}</small></span></button>)}</div> : null}
      <div className={styles.composerFooter}>
        <button type="button" className={styles.iconButton} aria-label={t("roomUx.attach")} disabled={uploading} onClick={() => fileInput.current?.click()}><AliIcon name="plus" size={19} /></button>
        <button type="button" className={styles.iconButton} aria-label={t("roomUx.selectMember")} onClick={() => { const caret = textarea.current?.selectionStart ?? draft.value.length; setQuery({ start: caret, end: caret, text: "" }); setMentionIndex(0); focus(); }}>@</button>
        {room.coordination.mode === "team" ? <button type="button" className={styles.newTaskButton} aria-pressed={roomInput.intent === "new_task"} title={t("roomUx.newTaskHint")} onClick={() => { commit({ ...draft, roomInput: { intent: "new_task", mentions: roomInput.mentions } }); focus(); }}>{t("roomUx.newTask")}</button> : null}
        <RoomSendHint sending={busy} receipt={latestReceipt} shortcut={shortcut} newlineShortcut={newlineShortcut} />
        <button type="button" className={styles.sendButton} aria-label={t("roomUx.send")} disabled={busy || uploading || (!draft.value.trim() && !draft.files.length)} onClick={() => void send()}><AliIcon name="send" size={18} /></button>
      </div>
      <input ref={fileInput} type="file" hidden multiple onChange={(event) => {
        const files = Array.from(event.target.files ?? []); event.target.value = ""; if (!files.length) return;
        const key = scope; setUploading(true); setError(null);
        void storeBrowserFiles(files, files.map((file) => file.name)).then((saved) => { if (currentScope.current === key) commit({ ...current.current, files: [...current.current.files, ...saved] }); }).catch((reason) => { if (currentScope.current === key) setError(String(reason)); }).finally(() => { if (currentScope.current === key) setUploading(false); });
      }} />
    </div>
  </div>;
}
