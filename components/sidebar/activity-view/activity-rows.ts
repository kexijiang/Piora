import type { SessionFlags } from "@/lib/session-flags";
import { getActivityWait, type TaskRuntimeSnapshot } from "@/lib/task-status";
import type { SessionInfo } from "@/lib/types";

export const ACTIVITY_OPTIONS_KEY = "piora-sidebar-activity-options:v1";
export const ACTIVITY_MODE_KEY = "piora-sidebar-activity";
export const activityDefaults = { priority: true, pinned: true, scheduled: false };
export type ActivityOptions = typeof activityDefaults;

export type ActivityState = "approval" | "input" | "interaction" | "running" | "retry" | "compacting" | "stopping" | "subagents" | "backgroundTasks" | "unread";
type ActivityStatus = { state: ActivityState; tier: 0 | 1 | 2; at?: number; sideId?: string };
export type ActivityRow =
  | { kind: "heading"; key: string; label: "pinned" }
  | { kind: "heading"; key: string; label: "date"; bucket: "today" | "yesterday" | "week" | "older" }
  | { kind: "session"; key: string; session: SessionInfo; status?: ActivityStatus };

function getStatus(snapshot: TaskRuntimeSnapshot | undefined, running: boolean, unread: boolean): ActivityStatus | undefined {
  if (snapshot) {
    const wait = getActivityWait(snapshot);
    if (wait) return { state: wait.kind, tier: 0, at: wait.since };
    const sideWait = snapshot.sideChatActivity?.filter(side => side.wait).sort((left, right) =>
      (left.wait?.since ?? Infinity) - (right.wait?.since ?? Infinity) || left.id.localeCompare(right.id),
    )[0];
    if (sideWait?.wait) return { state: sideWait.wait.kind, tier: 0, at: sideWait.wait.since, sideId: sideWait.id };
    if (snapshot.runtime !== "idle") {
      const state = snapshot.runtime !== "running" ? snapshot.runtime : snapshot.activity?.kind === "retry" ? "retry"
        : snapshot.runningSubagentCount && !snapshot.activity ? "subagents" : "running";
      return { state, tier: 1, at: snapshot.startedAt };
    }
    const side = snapshot.sideChatActivity?.find(item => item.runtime !== "idle");
    if (side && side.runtime !== "idle") return { state: side.runtime, tier: 1, at: side.startedAt, sideId: side.id };
    if (snapshot.runningSideChatIds?.length) return { state: "running", tier: 1, sideId: snapshot.runningSideChatIds[0] };
    if ((snapshot.runningBackgroundTaskCount ?? 0) > 0) {
      return { state: "backgroundTasks", tier: 1, at: snapshot.backgroundTaskStartedAt };
    }
  }
  if (running) return { state: "running", tier: 1 };
  if (unread) return { state: "unread", tier: 2 };
}

export function activityTime(session: SessionInfo): number {
  const modified = Date.parse(session.modified);
  return Number.isFinite(modified) ? modified : Date.parse(session.created) || 0;
}

export function activityDay(session: SessionInfo): number {
  return new Date(activityTime(session)).setHours(0, 0, 0, 0);
}

interface ActivityRowInput {
  sessions: readonly SessionInfo[];
  flags: SessionFlags;
  snapshots: readonly TaskRuntimeSnapshot[];
  running: ReadonlySet<string>;
  unread: ReadonlySet<string>;
  options: ActivityOptions;
  today?: Date;
}

export function buildActivityRows({ sessions, flags, snapshots, running, unread, options, today = new Date() }: ActivityRowInput) {
  type SessionRow = Extract<ActivityRow, { kind: "session" }>;
  const byId = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));
  const eligible = new Set<string>();
  const priority: SessionRow[] = [];
  const pinned: SessionRow[] = [];
  const dated: SessionRow[] = [];

  for (const session of sessions) {
    const flag = flags[session.id];
    if (flag?.archived || eligible.has(session.id)) continue;
    eligible.add(session.id);
    const status = getStatus(byId.get(session.id), running.has(session.id), unread.has(session.id));
    if (!options.scheduled && session.scheduledSession && (!status || status.tier === 2)) continue;
    const row: SessionRow = { kind: "session", key: session.id, session, status };
    if (options.priority && status) priority.push(row);
    else if (options.pinned && flag?.pinned) pinned.push(row);
    else dated.push(row);
  }

  const latest = (left: SessionRow, right: SessionRow) =>
    activityTime(right.session) - activityTime(left.session) || left.key.localeCompare(right.key);
  priority.sort((left, right) => {
    const a = left.status!;
    const b = right.status!;
    return a.tier - b.tier
      || (a.tier === 0 ? (a.at ?? Infinity) - (b.at ?? Infinity) : (b.at ?? 0) - (a.at ?? 0))
      || latest(left, right);
  });
  pinned.sort((left, right) =>
    (Date.parse(flags[right.key]?.pinnedAt ?? "") || 0) - (Date.parse(flags[left.key]?.pinnedAt ?? "") || 0) || latest(left, right));
  dated.sort(latest);

  const rows: ActivityRow[] = [...priority];
  if (pinned.length) rows.push({ kind: "heading", key: "heading:pinned", label: "pinned" }, ...pinned);
  let previousBucket: string | undefined;
  const now = calendarDay(today);
  for (const row of dated) {
    const age = (now - calendarDay(new Date(activityTime(row.session)))) / 86_400_000;
    const bucket = age <= 0 ? "today" : age === 1 ? "yesterday" : age <= 6 ? "week" : "older";
    if (bucket !== previousBucket) {
      rows.push({ kind: "heading", key: "heading:bucket:" + bucket, label: "date", bucket });
      previousBucket = bucket;
    }
    rows.push(row);
  }
  return { rows, eligible, hasPriority: priority.length > 0 };
}

function calendarDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

// Project trees retain their individual calendar days.
export function activityDateLabel(day: number, today: Date, locale: string, todayLabel: string, yesterdayLabel: string): string {
  const date = new Date(day);
  const calendarDaysAgo = (calendarDay(today) - calendarDay(date)) / 86_400_000;
  if (calendarDaysAgo === 0) return todayLabel;
  if (calendarDaysAgo === 1) return yesterdayLabel;
  if (calendarDaysAgo >= 2 && calendarDaysAgo <= 6) return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
  return new Intl.DateTimeFormat(locale, {
    month: "short", day: "numeric", ...(today.getFullYear() !== date.getFullYear() && { year: "numeric" }),
  }).format(date);
}
