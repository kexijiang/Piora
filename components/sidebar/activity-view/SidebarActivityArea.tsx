"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import { refreshRunningTaskSnapshots } from "@/hooks/useTaskStatus";
import type { SessionFlags } from "@/lib/session-flags";
import { getProjectLabel } from "@/lib/session-project-groups";
import type { TaskRuntimeSnapshot } from "@/lib/task-status";
import type { SessionInfo } from "@/lib/types";
import { AliIcon } from "../../AliIcon";
import { useSidebarClock } from "../useSidebarClock";
import { VirtualList, type VirtualListHandle } from "../../VirtualList";
import { ActivityOptionsMenu } from "./ActivityOptionsMenu";
import {
  ACTIVITY_OPTIONS_KEY, activityDefaults, activityTime, buildActivityRows,
  type ActivityOptions, type ActivityState,
} from "./activity-rows";
import { useActivityPreviews, useActivitySessions } from "./useActivitySessions";
import styles from "./SidebarActivity.module.css";

const statusLabels = {
  approval: "activity.needsApproval", input: "activity.needsInput", interaction: "activity.needsInteraction",
  running: "activity.running", retry: "activity.retry", compacting: "activity.compacting",
  stopping: "activity.stopping", subagents: "activity.subagents", backgroundTasks: "activity.backgroundTasks", unread: "activity.unread",
} as const satisfies Record<ActivityState, string>;
const estimateRow = (key: string) => key.startsWith("heading:") ? 44 : 48;
const emptyRows: SessionInfo[] = [];

function loadOptions(): ActivityOptions {
  try {
    const stored = JSON.parse(window.localStorage.getItem(ACTIVITY_OPTIONS_KEY) ?? "null") as Partial<ActivityOptions> | null;
    return {
      priority: typeof stored?.priority === "boolean" ? stored.priority : activityDefaults.priority,
      pinned: typeof stored?.pinned === "boolean" ? stored.pinned : activityDefaults.pinned,
      scheduled: typeof stored?.scheduled === "boolean" ? stored.scheduled : activityDefaults.scheduled,
    };
  } catch { return activityDefaults; }
}

interface Props {
  active: boolean;
  catalog: SessionInfo[];
  flags: SessionFlags;
  flagsReady: boolean;
  catalogComplete: boolean;
  loading: boolean;
  unavailable: boolean;
  snapshots: TaskRuntimeSnapshot[];
  running: ReadonlySet<string>;
  unread: ReadonlySet<string>;
  selectedId: string | null;
  projectAliases: Record<string, string>;
  select: (session: SessionInfo, sideId?: string) => Promise<boolean>;
  retryCatalog: () => void;
  markRead: (ids: ReadonlySet<string>) => void;
  openArchived: () => void;
}

export function SidebarActivityArea({
  active, catalog, flags, flagsReady, catalogComplete, loading, unavailable, snapshots, running, unread,
  selectedId, projectAliases, select, retryCatalog, markRead, openArchived,
}: Props) {
  const { t, locale } = useI18n();
  const menuId = useId();
  const [options, setOptions] = useState(loadOptions);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [range, setRange] = useState({ start: 0, end: 0 });
  const today = useSidebarClock(active, true);
  const [focusedKey, setFocusedKey] = useState<string>();
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualList = useRef<VirtualListHandle>(null);
  const selection = useRef(0);
  const savedScroll = useRef(0);
  const sessions = useActivitySessions(active, catalog, snapshots);
  const { rows, eligible, hasPriority } = useMemo(() => buildActivityRows({ sessions, flags, snapshots, running, unread, options, today }),
    [sessions, flags, snapshots, running, unread, options, today]);
  const rowIndex = useMemo(() => new Map(rows.map((row, index) => [row.key, { row, index }])), [rows]);
  const keys = useMemo(() => rows.map(row => row.key), [rows]);
  const canMarkRead = flagsReady && catalogComplete && [...unread].some(id => eligible.has(id));

  useEffect(() => {
    if (!active) setMenuOpen(false);
  }, [active]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!active || !element) return;
    element.scrollTop = savedScroll.current;
    const save = () => { if (element.clientHeight) savedScroll.current = element.scrollTop; };
    element.addEventListener("scroll", save, { passive: true });
    return () => element.removeEventListener("scroll", save);
  }, [active]);

  const visibleSessions = useMemo(() => {
    if (!active) return emptyRows;
    return rows.slice(range.start, range.end).flatMap(row => row.kind === "session" ? [row.session] : []);
  }, [active, rows, range]);
  const previews = useActivityPreviews(active, visibleSessions);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) menuAnchor.current?.focus({ preventScroll: true });
  }, []);

  const updateOption = (key: keyof ActivityOptions) => {
    const next = { ...options, [key]: !options[key] };
    setOptions(next);
    try { window.localStorage.setItem(ACTIVITY_OPTIONS_KEY, JSON.stringify(next)); } catch { /* Storage is optional. */ }
  };

  const open = async (session: SessionInfo, sideId?: string) => {
    const attempt = ++selection.current;
    setOpenFailed(false);
    try { if (await select(session, sideId)) return; } catch { /* Show the same message for invalid or removed targets. */ }
    if (attempt === selection.current) {
      setOpenFailed(true);
      retryCatalog();
    }
  };

  const focusRow = (index: number, direction: -1 | 1) => {
    while (index >= 0 && index < rows.length) {
      const row = rows[index];
      if (row.kind === "session") {
        setFocusedKey(row.key);
        const selector = `[data-activity-session="${CSS.escape(row.key)}"]`;
        const target = scrollRef.current?.querySelector<HTMLButtonElement>(selector);
        if (target) {
          virtualList.current?.cancelNavigation();
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "nearest", inline: "nearest" });
          return;
        }
        virtualList.current?.scrollToKey(row.key);
        requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true }));
        return;
      }
      index += direction;
    }
  };

  const title = t(hasPriority ? "activity.priority" : "activity.recent");
  return (
    <section className={styles.area} aria-label={t("commands.activityView")} hidden={!active}>
      <div className={styles.toolbar}>
        <h2>{title}</h2>
        <button ref={menuAnchor} type="button" aria-label={t("activity.options")} aria-haspopup="menu"
          aria-controls={menuOpen ? menuId : undefined} aria-expanded={active && menuOpen}
          title={t("activity.options")} onClick={() => menuOpen ? closeMenu(false) : setMenuOpen(true)}>
          <AliIcon name="sliders" size={16} />
        </button>
      </div>
      {active && menuOpen && <ActivityOptionsMenu id={menuId} anchor={menuAnchor} options={options} update={updateOption}
        close={closeMenu} canMarkRead={canMarkRead} markRead={() => markRead(eligible)} openArchived={openArchived} />}
      {(unavailable || openFailed) && <div className={styles.notice} role="status">
        <span>{t(openFailed ? "activity.unavailableSession" : "activity.stale")}</span>
        <button type="button" onClick={() => { setOpenFailed(false); retryCatalog(); refreshRunningTaskSnapshots(); }}>{t("activity.retryLoad")}</button>
      </div>}
      {rows.length === 0 && <p className={styles.notice} role="status">{t(loading ? "activity.loading" : "activity.empty")}</p>}
      <div className={styles.scroll} ref={scrollRef} data-tooltip-scope>
        <VirtualList
          keys={keys}
          scrollContainer={scrollRef}
          handleRef={virtualList}
          estimate={estimateRow}
          onWindowChange={setRange}
          pinnedKeys={focusedKey && rowIndex.has(focusedKey) ? [focusedKey] : undefined}
          renderItem={key => {
            const { row, index } = rowIndex.get(key)!;
            if (row.kind === "heading") {
              const label = row.label === "pinned" ? t("activity.pinned")
                : t(`activity.${row.bucket}`);
              return <h3 className={styles.heading} data-activity-group={row.label}>{label}</h3>;
            }
            const { session, status } = row;
            const root = session.projectRoot ?? session.cwd;
            const project = session.projectless ? t("activity.projectless") : projectAliases[root] ?? getProjectLabel(root);
            const label = status ? t(statusLabels[status.state]) : "";
            const statusLabel = status?.sideId ? t("activity.sideChatStatus", { status: label }) : label;
            const chatTitle = session.name || session.firstMessage || t("sidebar.newConversation");
            const cachedPreview = previews.get(session.id);
            const preview = cachedPreview && cachedPreview.modified === session.modified ? cachedPreview.text : undefined;
            const modified = activityTime(session);
            // The grouping clock can lag a newly arrived session by up to 30 seconds.
            const now = new Date();
            return (
              <button type="button" className={styles.row} data-activity-session={session.id}
                aria-current={session.id === selectedId ? "true" : undefined}
                aria-label={[chatTitle, project, statusLabel].filter(Boolean).join(" · ")}
                data-live-tooltip={session.id}
                title={preview && preview !== chatTitle ? `${chatTitle}\n${preview}` : chatTitle}
                onFocus={() => setFocusedKey(key)} onBlur={() => setFocusedKey(current => current === key ? undefined : current)}
                onClick={() => void open(session, status?.sideId)}
                onKeyDown={event => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  const direction = event.key === "ArrowDown" ? 1 : -1;
                  event.preventDefault();
                  focusRow(index + direction, direction);
                }}>
                <span className={styles.copy}>
                  <span className={styles.title}>{chatTitle}</span>
                  <span className={styles.meta}>
                    <span className={styles.project}>{project}</span>
                    {statusLabel && <span className={styles.status} data-tier={status?.tier}>· {statusLabel}</span>}
                    {modified !== 0 && (
                      <time dateTime={new Date(modified).toISOString()}>
                        · {now.getTime() - modified < 1_000 ? t("activity.justNow") : formatRelativeTime(new Date(modified), locale, now)}
                      </time>
                    )}
                  </span>
                </span>
                <span className={styles.marker} data-tier={status?.tier} aria-hidden="true">
                  {status?.tier === 0 && <AliIcon name="alert" size={14} />}
                </span>
              </button>
            );
          }}
        />
      </div>
    </section>
  );
}
