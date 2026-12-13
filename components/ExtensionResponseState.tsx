"use client";

import type { Displayed } from "@/hooks/session/dialog-queue";
import { useI18n } from "@/hooks/useI18n";

/** Acknowledgement state is scoped to this prompt, including in side chats. */
export function ExtensionResponseState({request, fallback}: {
  request: Displayed<{id: string}>;
  fallback?: string;
}) {
  const { t } = useI18n();
  const { delivery, more } = request.responseState ?? {};
  const error = delivery === "unconfirmed";
  const text = [
    error ? t("approval.unconfirmed") : delivery === "sending" ? t("approval.sending") : undefined,
    more ? t("approval.queued", { count: more }) : undefined,
  ].filter(Boolean).join(" · ") || fallback;
  if (!text) return null;
  return <span role={error ? "alert" : "status"} data-response-state={delivery ?? "pending"}
    style={{
      display: "block", overflowWrap: "anywhere", fontSize: "var(--text-xs)", lineHeight: 1.5,
      color: error ? "color-mix(in srgb, var(--text) 74%, var(--status-attention))" : "var(--text-muted)",
      ...(error && { fontWeight: 550, borderInlineStart: "2px solid var(--status-attention)", paddingInlineStart: 6 }),
    }}>{text}</span>;
}
