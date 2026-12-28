"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "./WorkspacePanel.module.css";

interface Props {
  cwd: string;
  draft: string;
  stagedCount: number;
  busy: boolean;
  onApply: (message: string) => void;
}

export function CommitMessageGenerator({ cwd, draft, stagedCount, busy, onApply }: Props) {
  const { t } = useI18n();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState("");
  const [partial, setPartial] = useState(false);

  useLayoutEffect(() => {
    setPending(false);
    setProposal("");
    setError("");
    setPartial(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [cwd, draft, stagedCount, busy]);

  async function generate() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setPending(false);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    setProposal("");
    setPartial(false);
    try {
      const response = await fetch("/api/git/commit-message", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await response.json() as { message?: string; code?: string; truncated?: boolean };
      if (controller.signal.aborted) return;
      if (!response.ok || !data.message?.trim()) {
        setError(data.code === "model_unavailable" ? t("review.generateNoModel")
          : data.code === "stale_diff" ? t("review.generateStale")
          : data.code === "no_staged" ? t("review.generateNoChanges")
          : t("review.generateFailed"));
        return;
      }
      if (draft || data.truncated) {
        setProposal(data.message);
        setPartial(Boolean(data.truncated));
      } else {
        onApply(data.message);
      }
    } catch {
      if (!controller.signal.aborted) setError(t("review.generateFailed"));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return <div className={styles.commitGenerator}>
    <div>
      <button type="button" onClick={() => void generate()} disabled={busy || !stagedCount}
        aria-describedby="commit-generation-hint">
        <AliIcon name={pending ? "close" : "sparkles"} size={14} />
        {pending ? t("review.generateCancel") : t("review.generateChinese")}
      </button>
      <span id="commit-generation-hint" role="status">{!stagedCount ? t("review.generateStageFirst")
        : pending ? t("review.generating") : t("review.generateScope")}</span>
    </div>
    {error && <span role="alert">{error}</span>}
    {proposal && <section aria-label={t("review.generatePreview")}>
      {partial && <strong>{t("review.generatePartial")}</strong>}
      <p>{proposal}</p>
      <button type="button" onClick={() => onApply(proposal)}>{t("review.generateApply")}</button>
      <button type="button" onClick={() => setProposal("")}>{t("review.generateDismiss")}</button>
    </section>}
  </div>;
}
