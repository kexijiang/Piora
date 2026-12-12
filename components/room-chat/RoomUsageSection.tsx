"use client";

import type { RoomUsageSummary } from "@/lib/room-types";
import { useI18n } from "@/hooks/useI18n";
import { RoomDelegates } from "../identities/Collaboration";
import { useIdentityText } from "../identities/labels";
import styles from "../RoomWorkspace.module.css";

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function formatCostUsd(costUsd: number): string {
  if (costUsd >= 1) return `$${costUsd.toFixed(2)}`;
  if (costUsd >= 0.01) return `$${costUsd.toFixed(3)}`;
  return `$${costUsd.toFixed(4)}`;
}

export function RoomUsagePill({
  usage,
  onClick,
}: {
  usage: RoomUsageSummary | null;
  onClick: () => void;
}) {
  const { t } = useI18n();
  if (!usage || usage.totals.totalTokens <= 0) return null;
  const parts = [
    t("roomUx.usageTokensShort", { tokens: formatCompactTokens(usage.totals.totalTokens) }),
    ...(usage.totals.cacheHitRate > 0 ? [t("roomUx.usageCacheRate", { rate: usage.totals.cacheHitRate })] : []),
    ...(usage.totals.hasKnownCost ? [formatCostUsd(usage.totals.costUsd)] : []),
  ];
  return (
    <button type="button" className={styles.usagePill} title={t("roomUx.usageTitle")} onClick={onClick}>
      {parts.join(" · ")}
    </button>
  );
}

export function RoomUsageSection({ usage }: { usage: RoomUsageSummary | null }) {
  const { t } = useI18n();
  const text = useIdentityText();
  if (!usage || usage.totals.totalTokens <= 0) {
    return (
      <section className={styles.usageSection}>
        <h4>{t("roomUx.usageTitle")}</h4>
        <p className={styles.detailHint}>{t("roomUx.usageEmpty")}</p>
      </section>
    );
  }
  const activeMembers = usage.members.filter((item) => item.totalTokens > 0);
  return (
    <section className={styles.usageSection} data-room-usage="">
      <div className={styles.usageHeader}>
        <h4>{t("roomUx.usageTitle")}</h4>
        <span>
          {t("roomUx.usageTokensShort", { tokens: formatCompactTokens(usage.totals.totalTokens) })}
          {usage.totals.hasKnownCost ? ` · ${formatCostUsd(usage.totals.costUsd)}` : ""}
        </span>
      </div>
      <div className={styles.usageStatsRow}>
        {usage.totals.hasUnknownCost && <span className={styles.badge}>{text(usage.totals.hasKnownCost ? "partialCost" : "unknownCost")}</span>}
        <span className={styles.badge}>{t("roomUx.usageTurns", { count: usage.totals.turns })}</span>
        {usage.totals.cacheHitRate > 0 ? (
          <span className={styles.badge}>{t("roomUx.usageCacheRate", { rate: usage.totals.cacheHitRate })}</span>
        ) : null}
      </div>
      {activeMembers.length > 0 ? (
        <ul className={styles.usageMemberList}>
          {activeMembers.map((member) => {
            const share = usage.totals.totalTokens > 0
              ? Math.max(4, Math.round((member.totalTokens / usage.totals.totalTokens) * 100))
              : 0;
            return (
              <li key={member.memberId} className={styles.usageMemberRow}>
                <div className={styles.usageMemberMeta}>
                  <strong>{member.memberName}</strong>
                  <small>
                    {formatCompactTokens(member.totalTokens)}
                    {member.cacheHitRate > 0 ? ` · ${member.cacheHitRate}%` : ""}
                    {member.hasKnownCost ? ` · ${formatCostUsd(member.costUsd)}` : ""}
                  </small>
                </div>
                <div className={styles.usageBarTrack}>
                  <div className={styles.usageBarFill} style={{ width: `${share}%` }} />
                </div>
                <RoomDelegates member={member}/>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
