"use client";

import { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../../AliIcon";
import { focusFirstSidebarMenuItem, navigateSidebarMenu, SidebarMenuItem, useSidebarMenuPosition } from "../SidebarMenu";
import menuStyles from "../SidebarMenu.module.css";
import styles from "./SidebarActivity.module.css";
import type { ActivityOptions } from "./activity-rows";

const toggles = {
  priority: "activity.priority",
  pinned: "activity.pinned",
  scheduled: "activity.scheduled",
} as const;

export function ActivityOptionsMenu({ id, anchor, options, update, close, canMarkRead, markRead, openArchived }: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  options: ActivityOptions;
  update: (key: keyof ActivityOptions) => void;
  close: (restoreFocus: boolean) => void;
  canMarkRead: boolean;
  markRead: () => void;
  openArchived: () => void;
}) {
  const { t } = useI18n();
  const menu = useRef<HTMLDivElement>(null);
  const rect = anchor.current?.getBoundingClientRect();
  const width = 184;
  const position = useSidebarMenuPosition(menu, { x: (rect?.right ?? width) - width, y: (rect?.bottom ?? 0) + 4 });

  useEffect(() => {
    focusFirstSidebarMenuItem(menu.current);
    const checkOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !anchor.current?.contains(event.target)) close(false);
    };
    document.addEventListener("pointerdown", checkOutside, true);
    return () => document.removeEventListener("pointerdown", checkOutside, true);
  }, [anchor, close]);

  return createPortal(
    <div
      ref={menu}
      id={id}
      role="menu"
      aria-label={t("activity.options")}
      className={`${menuStyles.menu} ${styles.menu}`}
      style={{ ...position, width }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor.current) close(false); }}
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
        else if (event.key === "Tab") close(true);
        else navigateSidebarMenu(event);
      }}
    >
      <div className={styles.menuHeading}>{t("activity.display")}</div>
      {(Object.keys(toggles) as (keyof ActivityOptions)[]).map(key => (
        <button key={key} type="button" role="menuitemcheckbox" aria-checked={options[key]} className={menuStyles.item} onClick={() => update(key)}>
          <span className={styles.check} data-checked={options[key]} aria-hidden="true">{options[key] && <AliIcon name="check" size={12} />}</span>
          <span>{t(toggles[key])}</span>
        </button>
      ))}
      <div className={menuStyles.separator} role="separator" />
      <SidebarMenuItem icon="check" label={t("activity.markAllRead")} disabled={!canMarkRead} onClick={() => { markRead(); close(true); }} />
      <SidebarMenuItem icon="archive" label={t("activity.archived")} onClick={() => { close(false); openArchived(); }} />
    </div>,
    document.body,
  );
}
