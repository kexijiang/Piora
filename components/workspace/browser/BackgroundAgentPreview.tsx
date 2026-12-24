"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { pollVisibleDocument } from "@/lib/visible-poller";
import styles from "../WorkspacePanel.module.css";

/** The session-scoped endpoints withhold private pages and never accept input. */
export function BackgroundAgentPreview({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const [frame, setFrame] = useState<{ src: string; url: string } | null>();
  useEffect(() => {
    const query = "?" + new URLSearchParams({ sessionId });
    let current: string | undefined;
    const clear = () => {
      if (current) URL.revokeObjectURL(current);
      current = undefined;
      setFrame(null);
    };
    const visibility = () => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", visibility);
    const polling = pollVisibleDocument(async signal => {
      const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]), cache: "no-store" } as const;
      try {
        const response = await fetch("/api/browser" + query, options);
        const page = response.ok ? await response.json() : null;
        if (signal.aborted) return;
        if (!page?.ready || typeof page.url !== "string") return clear();
        const screenshot = await fetch("/api/browser/screenshot" + query, options);
        if (signal.aborted) return;
        if (!screenshot.ok || !screenshot.headers.get("Content-Type")?.startsWith("image/")) return clear();
        const blob = await screenshot.blob();
        if (signal.aborted) return;
        if (current) URL.revokeObjectURL(current);
        current = URL.createObjectURL(blob);
        setFrame({ src: current, url: page.url });
      } catch {
        if (!signal.aborted) clear();
      }
    }, 1500);
    return () => {
      polling.stop();
      document.removeEventListener("visibilitychange", visibility);
      if (current) URL.revokeObjectURL(current);
    };
  }, [sessionId]);
  return <div className={styles.backgroundPreview}>
    {frame ? <>
      <span dir="ltr" title={frame.url}>{frame.url}</span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={frame.src} alt={t("browser.agentPagePreview")} draggable={false} />
    </> : <span role="status">{t(frame === undefined ? "browser.agentConnecting" : "browserPreview.unavailable")}</span>}
  </div>;
}
