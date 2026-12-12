"use client";

import { lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { cardValues, parseReplyCard, type CardValues, type ReplyCard } from "@/lib/intelligent-ui/card";
import { ReplyInteractionContext } from "./ReplyInteractionContext";
import { ReplyCardSnapshot } from "./ReplyCardSnapshot";
import { RenderErrorBoundary } from "../RenderErrorBoundary";

const InteractiveReplyCard = lazy(() => import("./InteractiveReplyCard").then(module => ({ default: module.InteractiveReplyCard })));

function ValidCard({ card, source, storageKey }: { card: ReplyCard; source: string; storageKey?: string }) {
  const settings = useContext(ReplyInteractionContext);
  const [saved, setSaved] = useState<unknown>();
  const values = cardValues(card, saved);
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (saved?.source === source) setSaved(saved.values);
    } catch { /* Invalid or unavailable storage leaves the card usable with initial values. */ }
  }, [source, storageKey]);
  const update = (next: CardValues) => {
    setSaved(next);
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ source, values: next })); } catch { /* Keep edits in memory. */ }
  };
  const snapshot = <ReplyCardSnapshot card={card} values={values} showInputs />;
  return <section className="reply-card" aria-label={card.title}>
    <h3>{card.title}</h3>
    <p>{card.summary}</p>
    {settings?.enabled ? <RenderErrorBoundary resetKey={source} fallback={snapshot}>
      <Suspense fallback={snapshot}>
        <InteractiveReplyCard card={card} values={values} update={update} insertFollowUp={settings.insertFollowUp} />
      </Suspense>
    </RenderErrorBoundary> : snapshot}
  </section>;
}

export function ReplyCardBlock({ source, id, streaming }: { source: string; id?: string; streaming: boolean }) {
  const { t } = useI18n();
  const specification = source.trim();
  const card = useMemo(() => parseReplyCard(specification), [specification]);
  if (!card) return <p className="reply-card-status" role="status">
    {t(streaming ? "intelligentUi.receiving" : "intelligentUi.invalid")}
  </p>;
  return <ValidCard key={`${id ?? ""}\n${specification}`} source={specification} card={card}
    storageKey={id ? `piora:reply-card:v1:${id}` : undefined} />;
}
