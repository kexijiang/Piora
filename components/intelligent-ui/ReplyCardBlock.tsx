"use client";

import { lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { cardValues, parseReplyCard, validInputs, type CardValues, type ReplyCard } from "@/lib/intelligent-ui/card";
import { cardKey } from "@/lib/intelligent-ui/snapshot";
import { ReplyInteractionContext } from "./ReplyInteractionContext";
import { ReplyCardSnapshot } from "./ReplyCardSnapshot";
import { RenderErrorBoundary } from "../RenderErrorBoundary";

const InteractiveReplyCard = lazy(() => import("./InteractiveReplyCard").then(module => ({ default: module.InteractiveReplyCard })));

function loadEdits(key: string | undefined, source: string, card: ReplyCard) {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved && typeof saved.source === "string" && saved.values) {
      return { values: cardValues(card, saved.values), changed: saved.source !== source || !validInputs(card, saved.values), edited: true };
    }
  } catch { /* Keep the original, validated inputs. */ }
  return { values: cardValues(card), changed: false, edited: false };
}

function ValidCard({ card, source, id, branch }: { card: ReplyCard; source: string; id?: string; branch: string }) {
  const settings = useContext(ReplyInteractionContext);
  const { t } = useI18n();
  const storageKey = id ? cardKey(id, branch) : undefined;
  const [{ values, changed, edited }, setSaved] = useState(() => loadEdits(storageKey, source, card));
  useEffect(() => {
    if (id) settings?.remember?.(id, edited && !changed ? values : undefined);
  }, [settings, id, edited, changed, values]);
  const [volatile, setVolatile] = useState(false);
  const update = (next: CardValues) => {
    setSaved({ values: next, changed: false, edited: true });
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ source, values: next }));
      setVolatile(false);
    } catch { setVolatile(true); }
  };
  const snapshot = <ReplyCardSnapshot card={card} values={values} showInputs />;
  return <section className="reply-card" aria-label={card.title}>
    <h3>{card.title}</h3>
    <p>{card.summary}</p>
    {volatile && <p role="status">{t("intelligentUi.volatile")}</p>}
    {changed && <p role="status">{t("intelligentUi.changed")}</p>}
    {settings?.enabled && changed && <div className="reply-card-actions">
      <button type="button" onClick={() => update(values)}>{t("intelligentUi.keep")}</button>
      <button type="button" onClick={() => update(cardValues(card))}>{t("intelligentUi.reset")}</button>
    </div>}
    {settings?.enabled && !changed ? <RenderErrorBoundary resetKey={source} fallback={snapshot}>
      <Suspense fallback={snapshot}>
        <InteractiveReplyCard card={card} values={values} update={update} insertFollowUp={settings.insertFollowUp}
          identity={id && storageKey ? { id, storageKey, branch, source } : undefined} />
      </Suspense>
    </RenderErrorBoundary> : snapshot}
  </section>;
}

const pendingScopes = new Map<string, Promise<string>>();
function useBranch() {
  const scope = useContext(ReplyInteractionContext);
  const query = scope?.sessionId && scope.branched && scope.leaf
    ? "/api/sessions/" + encodeURIComponent(scope.sessionId) + "/history?branchKey=1&leafId=" + encodeURIComponent(scope.leaf) : "";
  const [result, setResult] = useState<{ query: string; key?: string }>();
  useEffect(() => {
    if (!query) return;
    let live = true;
    const request = pendingScopes.get(query) ?? fetch(query, { signal: AbortSignal.timeout(12_000) })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || typeof body.branchKey !== "string") throw new Error("Invalid branch");
        return body.branchKey as string;
      }).finally(() => pendingScopes.delete(query));
    pendingScopes.set(query, request);
    request.then(key => { if (live) setResult({ query, key }); }, () => { if (live) setResult({ query }); });
    return () => { live = false; };
  }, [query]);
  return !query ? scope?.branch ?? "" : result?.query === query ? result.key : null;
}

export function ReplyCardBlock({ source, id, streaming }: { source: string; id?: string; streaming: boolean }) {
  const { t } = useI18n();
  const specification = source.trim();
  const branch = useBranch();
  const card = useMemo(() => parseReplyCard(specification), [specification]);
  if (!card) return <p className="reply-card-status" role="status">
    {t(streaming ? "intelligentUi.receiving" : "intelligentUi.invalid")}
  </p>;
  if (branch == null) return <section className="reply-card"><h3>{card.title}</h3><p>{card.summary}</p>
    <p role="status">{t(branch === null ? "intelligentUi.receiving" : "intelligentUi.unavailable")}</p>
    <ReplyCardSnapshot card={card} values={cardValues(card)} showInputs />
  </section>;
  return <ValidCard key={`${branch}\n${id ?? ""}\n${specification}`} source={specification} card={card} branch={branch} id={id} />;
}
