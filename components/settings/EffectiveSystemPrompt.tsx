"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import styles from "../SystemPromptEditor.module.css";
import controls from "./SettingsPrimitives.module.css";

interface Preview {
  source: "live" | "recorded";
  systemPrompt: string | null;
}

function SessionPromptContent({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<Preview | "failed" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/system-prompt?view=effective`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json() as Preview;
        if ((body.source !== "live" && body.source !== "recorded")
          || (body.systemPrompt !== null && typeof body.systemPrompt !== "string")) throw new Error("Invalid system prompt");
        if (!controller.signal.aborted) setPreview(body);
      } catch {
        if (!controller.signal.aborted) setPreview("failed");
      }
    })();
    return () => controller.abort();
  }, [attempt, sessionId]);

  if (preview === null) return <small role="status">{t("system.effectiveLoading")}</small>;
  if (preview === "failed") return (
    <div className={styles.feedback}>
      <small role="alert">{t("system.effectiveFailed")}</small>
      <button type="button" className={controls.button} onClick={() => { setPreview(null); setAttempt(n => n + 1); }}>
        {t("common.retry")}
      </button>
    </div>
  );
  if (preview.systemPrompt === null) return <small>{t("system.noRecordedPrompt")}</small>;
  return (
    <>
      {preview.source === "recorded" ? <small>{t("system.recordedPrompt")}</small> : null}
      <pre>{preview.systemPrompt || t("system.empty")}</pre>
    </>
  );
}

export function EffectiveSystemPrompt({ sessionId }: { sessionId?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <details className={styles.effectivePrompt} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span><strong>{t("system.effectiveLabel")}</strong><small>{t("system.effectiveDescription")}</small></span>
      </summary>
      {open && (sessionId
        ? <SessionPromptContent key={sessionId} sessionId={sessionId} />
        : <small>{t("system.noSelectedSession")}</small>)}
    </details>
  );
}
