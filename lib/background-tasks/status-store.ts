import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeTaskRecord } from "./exit-state";
import { getRuntimeAgentDataDirectory } from "../runtime-home";
import type {
  BackgroundTaskChangesPayload,
  BackgroundTaskRecord,
  SessionBackgroundTasksSummary,
} from "./types";

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_CHANGE_LOG = 500;

interface BackgroundTaskChangeState {
  epoch: string;
  cursor: number;
  changes: Array<{ cursor: number; sessionId: string }>;
  activeSummariesCache?: {
    root: string;
    cursor: number;
    summaries: SessionBackgroundTasksSummary[];
  };
}

const CHANGE_STATE_KEY = Symbol.for("piora.background-tasks.changes");
const globalStore = globalThis as typeof globalThis & {
  [CHANGE_STATE_KEY]?: BackgroundTaskChangeState;
};

function getChangeState(): BackgroundTaskChangeState {
  return globalStore[CHANGE_STATE_KEY] ??= {
    epoch: randomUUID(),
    cursor: 0,
    changes: [],
  };
}

export function isValidTaskSegment(value: string): boolean {
  return SAFE_SEGMENT.test(value) && value !== "." && value !== "..";
}

export function backgroundTasksRoot(): string {
  return join(getRuntimeAgentDataDirectory(), "piora", "background-tasks");
}

export function sessionTasksDirectory(sessionId: string): string {
  if (!isValidTaskSegment(sessionId)) throw new Error("Invalid sessionId");
  return join(backgroundTasksRoot(), sessionId);
}

export function taskRecordPath(sessionId: string, taskId: string): string {
  if (!isValidTaskSegment(taskId)) throw new Error("Invalid taskId");
  return join(sessionTasksDirectory(sessionId), `${taskId}.json`);
}

export function managedTaskLogPath(sessionId: string, taskId: string): string {
  if (!isValidTaskSegment(taskId)) throw new Error("Invalid taskId");
  return join(sessionTasksDirectory(sessionId), `${taskId}.log`);
}

export function recordBackgroundTaskChange(sessionId: string): void {
  const state = getChangeState();
  state.cursor += 1;
  state.changes.push({ cursor: state.cursor, sessionId });
  if (state.changes.length > MAX_CHANGE_LOG) {
    state.changes.splice(0, state.changes.length - MAX_CHANGE_LOG);
  }
}

export function readBackgroundTaskChanges(
  epoch: string | null | undefined,
  afterCursor: number,
): BackgroundTaskChangesPayload {
  const state = getChangeState();
  const validCursor = Number.isSafeInteger(afterCursor) && afterCursor >= 0;
  if (!epoch || !validCursor || epoch !== state.epoch) {
    return {
      bgTasksRefreshEpoch: state.epoch,
      bgTasksRefreshCursor: state.cursor,
      bgTaskChanges: [],
      bgTasksRefreshReset: Boolean(epoch && epoch !== state.epoch),
    };
  }
  const oldest = state.changes[0]?.cursor;
  if (afterCursor < state.cursor && oldest !== undefined && afterCursor < oldest - 1) {
    return {
      bgTasksRefreshEpoch: state.epoch,
      bgTasksRefreshCursor: state.cursor,
      bgTaskChanges: [],
      bgTasksRefreshReset: true,
    };
  }
  const changed = new Set<string>();
  for (const item of state.changes) {
    if (item.cursor > afterCursor) changed.add(item.sessionId);
  }
  return {
    bgTasksRefreshEpoch: state.epoch,
    bgTasksRefreshCursor: state.cursor,
    bgTaskChanges: [...changed],
  };
}

export function readTaskRecord(sessionId: string, taskId: string): BackgroundTaskRecord | null {
  if (!isValidTaskSegment(sessionId) || !isValidTaskSegment(taskId)) return null;
  const file = taskRecordPath(sessionId, taskId);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<BackgroundTaskRecord>;
    if (!parsed || parsed.id !== taskId || parsed.sessionId !== sessionId || typeof parsed.pid !== "number") {
      return null;
    }
    const record = parsed as BackgroundTaskRecord;
    if (record.status !== "running") return record;
    return normalizeTaskRecord(record, (record.exitCode != null || record.exitSignal) ? statSync(file).mtimeMs : undefined);
  } catch {
    return null;
  }
}

export function listSessionTaskRecords(sessionId: string): BackgroundTaskRecord[] {
  if (!isValidTaskSegment(sessionId)) return [];
  const dir = sessionTasksDirectory(sessionId);
  if (!existsSync(dir)) return [];
  const records: BackgroundTaskRecord[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    const taskId = entry.slice(0, -5);
    const record = readTaskRecord(sessionId, taskId);
    if (record) records.push(record);
  }
  return records.sort((a, b) => b.startedAt - a.startedAt);
}

export function listAllTaskRecords(): BackgroundTaskRecord[] {
  const root = backgroundTasksRoot();
  if (!existsSync(root)) return [];
  const all: BackgroundTaskRecord[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isValidTaskSegment(entry.name)) continue;
    all.push(...listSessionTaskRecords(entry.name));
  }
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export function listActiveSessionBackgroundSummaries(): SessionBackgroundTasksSummary[] {
  const state = getChangeState();
  const root = backgroundTasksRoot();
  if (
    state.activeSummariesCache
    && state.activeSummariesCache.root === root
    && state.activeSummariesCache.cursor === state.cursor
  ) {
    return state.activeSummariesCache.summaries;
  }
  const bySession = new Map<string, SessionBackgroundTasksSummary>();
  for (const record of listAllTaskRecords()) {
    if (record.dismissed) continue;
    let summary = bySession.get(record.sessionId);
    if (!summary) {
      summary = {
        sessionId: record.sessionId,
        runningCount: 0,
        totalVisibleCount: 0,
      };
      bySession.set(record.sessionId, summary);
    }
    summary.totalVisibleCount += 1;
    if (record.status === "running") {
      summary.runningCount += 1;
      summary.earliestStartedAt = summary.earliestStartedAt === undefined
        ? record.startedAt
        : Math.min(summary.earliestStartedAt, record.startedAt);
    }
  }
  const summaries = [...bySession.values()].filter((item) => item.runningCount > 0);
  state.activeSummariesCache = { root, cursor: state.cursor, summaries };
  return summaries;
}
