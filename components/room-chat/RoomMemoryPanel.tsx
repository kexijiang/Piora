"use client";

import { useEffect, useState } from "react";
import type { RoomMemoryFactKind, RoomSharedMemory } from "@/lib/room-types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "../RoomWorkspace.module.css";

const KIND_LABELS: Record<RoomMemoryFactKind, string> = {
  decision: "roomUx.memoryDecision",
  fact: "roomUx.memoryFact",
  open_question: "roomUx.memoryQuestion",
};

export function RoomMemoryPanel({
  roomId,
  sessionId,
  memory,
  onMemoryChange,
  onJumpToMessage,
}: {
  roomId: string;
  sessionId: string;
  memory: RoomSharedMemory;
  onMemoryChange: (next: RoomSharedMemory) => void;
  onJumpToMessage?: (messageId: string) => void;
}) {
  const { t } = useI18n();
  const [summaryDraft, setSummaryDraft] = useState(memory.rollingSummary);
  const [summaryDirty, setSummaryDirty] = useState(false);
  const [newKind, setNewKind] = useState<RoomMemoryFactKind>("decision");
  const [newContent, setNewContent] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!summaryDirty) setSummaryDraft(memory.rollingSummary);
  }, [memory.rollingSummary, summaryDirty]);

  const postMemory = async (payload: Record<string, unknown>, busyKey: string) => {
    setBusy(busyKey);
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, ...payload }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : data.error?.message ?? `HTTP ${response.status}`);
      if (data.memory) onMemoryChange(data.memory);
      return data;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const handleAddFact = async () => {
    if (!newContent.trim() || busy) return;
    const saved = await postMemory({ action: "add_fact", kind: newKind, content: newContent.trim() }, "add");
    if (saved) setNewContent("");
  };

  const handleSaveSummary = async () => {
    if (busy) return;
    const saved = await postMemory({ action: "update_summary", rollingSummary: summaryDraft }, "summary");
    if (saved) setSummaryDirty(false);
  };

  const handleCompact = async () => {
    if (busy) return;
    const saved = await postMemory({ action: "compact" }, "compact");
    if (saved?.memory) {
      setSummaryDraft(saved.memory.rollingSummary);
      setSummaryDirty(false);
    }
  };

  return (
    <div className={styles.memoryPanel}>
      <section className={styles.memorySection}>
        <div className={styles.memoryHeader}>
          <h4>{t("roomUx.memorySummary")}</h4>
          <button type="button" className={styles.textButton} disabled={Boolean(busy)} onClick={() => void handleCompact()}>
            {busy === "compact" ? t("roomUx.memoryCompacting") : t("roomUx.memoryCompact")}
          </button>
        </div>
        <p className={styles.detailHint}>
          {t("roomUx.memorySummaryHint")}
          {memory.summarizedThroughSeq > 0 ? ` · ${t("roomUx.memoryThroughSeq", { seq: memory.summarizedThroughSeq })}` : ""}
        </p>
        <textarea
          className={styles.memoryTextarea}
          rows={5}
          value={summaryDraft}
          placeholder={t("roomUx.memorySummaryPlaceholder")}
          onChange={(event) => { setSummaryDraft(event.target.value); setSummaryDirty(true); }}
        />
        {summaryDirty ? (
          <div className={styles.inlineActions}>
            <button type="button" className={styles.primaryButton} disabled={Boolean(busy)} onClick={() => void handleSaveSummary()}>
              {t("roomUx.memorySaveSummary")}
            </button>
            <button type="button" className={styles.textButton} disabled={Boolean(busy)} onClick={() => { setSummaryDraft(memory.rollingSummary); setSummaryDirty(false); }}>
              {t("roomUx.cancel")}
            </button>
          </div>
        ) : null}
      </section>

      <section className={styles.memorySection}>
        <h4>{t("roomUx.memoryBlackboard")}</h4>
        <div className={styles.memoryAddForm}>
          <select aria-label={t("roomUx.memoryBlackboard")} value={newKind} onChange={(event) => setNewKind(event.target.value as RoomMemoryFactKind)}>
            <option value="decision">{t("roomUx.memoryDecision")}</option>
            <option value="fact">{t("roomUx.memoryFact")}</option>
            <option value="open_question">{t("roomUx.memoryQuestion")}</option>
          </select>
          <input
            value={newContent}
            maxLength={500}
            placeholder={t("roomUx.memoryAddPlaceholder")}
            onChange={(event) => setNewContent(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void handleAddFact(); } }}
          />
          <button type="button" className={styles.primaryButton} disabled={Boolean(busy) || !newContent.trim()} onClick={() => void handleAddFact()}>
            {t("roomUx.memoryAdd")}
          </button>
        </div>
        {error ? <div className={styles.error} role="alert">{error}</div> : null}
        {memory.facts.length === 0 ? (
          <p className={styles.detailHint}>{t("roomUx.memoryEmpty")}</p>
        ) : (
          <ul className={styles.memoryFactList}>
            {memory.facts.slice().reverse().map((fact) => (
              <li key={fact.id} className={styles.memoryFactCard}>
                <div className={styles.memoryFactTop}>
                  <span className={styles.badge} data-memory-kind={fact.kind}>{t(KIND_LABELS[fact.kind])}</span>
                  {fact.authorName ? <small>{fact.authorName}</small> : null}
                  <div className={styles.memoryFactActions}>
                    {fact.sourceMessageId && onJumpToMessage ? (
                      <button type="button" className={styles.iconButton} aria-label={t("roomUx.viewSource")} title={t("roomUx.viewSource")} onClick={() => onJumpToMessage(fact.sourceMessageId!)}>
                        <AliIcon name="arrowright" size={14} />
                      </button>
                    ) : null}
                    <button type="button" className={styles.iconButton} disabled={Boolean(busy)} aria-label={t("roomUx.memoryDelete")} title={t("roomUx.memoryDelete")} onClick={() => void postMemory({ action: "remove_fact", factId: fact.id }, `del:${fact.id}`)}>
                      <AliIcon name="close" size={13} />
                    </button>
                  </div>
                </div>
                <p>{fact.content}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
