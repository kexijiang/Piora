"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { validInputs, type CardAction, type CardValues, type ReplyCard } from "@/lib/intelligent-ui/card";
import { useI18n } from "@/hooks/useI18n";
import { ReplyInteractionContext } from "./ReplyInteractionContext";
import { ReplyCardSnapshot } from "./ReplyCardSnapshot";

export interface CardIdentity { id: string; storageKey: string; branch: string; source: string }
type Operation = CardAction | "verify";
const statuses = ["saved", "verified", "preview", "blocked", "stale", "invalid", "failed", "missing", "conflict", "uncertain"] as const;
type Status = typeof statuses[number] | "pending" | "applied";
type Result = { operation: Operation; status: Status; path?: string; incoming?: CardValues; previous: CardValues };

export function CardActions({ card, identity, values, apply }: {
  card: ReplyCard; identity: CardIdentity; values: CardValues; apply: (values: CardValues) => void;
}) {
  const { t } = useI18n();
  const context = useContext(ReplyInteractionContext);
  const pending = useRef<AbortController | null>(null);
  const marker = identity.storageKey + ":pending";
  const [result, setResult] = useState<Result | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(marker) ?? "null");
      if (saved?.source === identity.source && validInputs(card, saved.values)) {
        return { operation: "save", status: "uncertain", previous: saved.values };
      }
    } catch { /* The server also guarantees create-only writes. */ }
    return null;
  });
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function run(operation: Operation) {
    if (!context?.sessionId || !context.connect || pending.current) return;
    const previous = operation === "verify" && result ? result.previous : values;
    const controller = new AbortController();
    pending.current = controller;
    setResult({ operation, status: "pending", previous });
    let release;
    let sent = false;
    try {
      release = await context.connect(context.sessionId);
      controller.signal.throwIfAborted();
      const { id, source, branch } = identity;
      if (operation === "save") {
        try { localStorage.setItem(marker, JSON.stringify({ source, values })); } catch { /* Keep local state. */ }
      }
      sent = true;
      const response = await fetch("/api/sessions/" + encodeURIComponent(context.sessionId) + "/card-action", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Piora-Action": "card" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(610_000)]),
        body: JSON.stringify({ operation, id, source, branch, values: previous }),
      });
      const data = await response.json();
      if (!statuses.includes(data.status) || (data.status === "preview" && !validInputs(card, data.values))) {
        throw new Error("Invalid action response");
      }
      if (operation !== "refresh" && data.status !== "uncertain" && (operation === "save" || ["verified", "missing", "conflict"].includes(data.status))) {
        try { localStorage.removeItem(marker); } catch { /* Recheck the same target next time. */ }
      }
      setResult({ operation, status: data.status, previous, path: data.path, incoming: data.values });
    } catch {
      setResult({ operation, status: sent && operation === "save" ? "uncertain" : "failed", previous });
    } finally {
      pending.current = null;
      release?.();
    }
  }

  const busy = result?.status === "pending";
  const check = result?.status === "uncertain" || (result?.operation === "verify" && ["blocked", "failed"].includes(result.status));
  const preview = result?.status === "preview" && result.incoming;
  const modified = result && JSON.stringify(result.previous) !== JSON.stringify(values);
  const retry = result && !check && ["failed", "blocked", "missing"].includes(result.status);
  return <div className="reply-tools">
    <p>{t(card.actions?.includes("refresh") ? "intelligentUi.files" : "intelligentUi.newFile")}</p>
    <div className="reply-card-actions">
      {card.actions?.map(action => <button key={action} type="button" disabled={!context?.connect || busy || check || Boolean(preview)}
        onClick={event => { if (event.currentTarget.form?.reportValidity()) void run(action); }}>
        {t(action === "save" ? "intelligentUi.save" : "intelligentUi.refresh")}
      </button>)}
      {check && <button type="button" disabled={!context?.connect} onClick={() => void run("verify")}>{t("intelligentUi.verify")}</button>}
      {retry && <button type="button" disabled={!context?.connect} onClick={event => {
        if (event.currentTarget.form?.reportValidity()) void run(result.operation === "refresh" ? "refresh" : "save");
      }}>{t("intelligentUi.retry")}</button>}
    </div>
    {result && <p role="status">{t(result.status === "invalid" ? "intelligentUi.invalidInputs" : `intelligentUi.${result.status}`)} {result.path}</p>}
    {preview && <>
      <ReplyCardSnapshot card={card} values={preview} showInputs />
      {modified && <p role="alert">{t("intelligentUi.edited")}</p>}
      <div className="reply-card-actions">
        <button type="button" disabled={Boolean(modified)} onClick={() => {
          apply(preview);
          setResult({ ...result, status: "applied" });
        }}>{t("intelligentUi.apply")}</button>
        <button type="button" onClick={() => setResult(null)}>{t("intelligentUi.discard")}</button>
      </div>
    </>}
  </div>;
}
