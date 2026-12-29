"use client";

import { useI18n } from "@/hooks/useI18n";
import type { ComputerTurnStats } from "@/lib/computer/turn-stats";

export function ComputerTurnSummary({ stats }: { stats?: ComputerTurnStats }) {
  const { t, locale } = useI18n();
  if (!stats) return null;
  const { succeeded, attempts, frames, tokens, elapsedMs, uncertain } = stats;
  const parts = [
    t("computerStep.rate", { succeeded, attempts, rate: Math.round(100 * succeeded / attempts) }),
    t("computerStep.frames", { count: frames }),
    uncertain ? t("computerStep.uncertain", { count: uncertain }) : null,
    elapsedMs !== undefined ? t("computerStep.time", { seconds: (elapsedMs / 1000).toFixed(1) }) : null,
    tokens !== undefined ? t("computerStep.tokens", { count: tokens.toLocaleString(locale) }) : null,
  ];
  return <div data-computer-stats="" style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)", marginBlock: 6, lineHeight: 1.7 }}
    title={t("computerStep.measurement")}>{parts.filter(Boolean).join(" · ")}</div>;
}
