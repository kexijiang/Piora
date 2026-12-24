import type { BackgroundTaskRecord, BackgroundTaskStatus } from "./types";
import type { ProcessProbeResult } from "./process-probe";

/** An exit code establishes success/failure, never the cause of termination. */
export function taskExit(
  code: number | null, signal?: string, fallback: BackgroundTaskStatus = "exited",
  stopped = false, endedAt = Date.now(),
) {
  const exitCode = code !== null && code > 0x7fff_ffff && code <= 0xffff_ffff ? code - 0x1_0000_0000 : code;
  const status: BackgroundTaskStatus = stopped ? "stopped" : signal ? "interrupted"
    : exitCode === null ? fallback : exitCode === 0 ? "completed" : "failed";
  return { status, endedAt, exitCode, exitCodeKnown: exitCode !== null, ...(signal ? { exitSignal: signal } : {}) };
}

export function probeExit(probe: ProcessProbeResult, fallback: BackgroundTaskStatus = "exited") {
  if (probe.alive === "unknown") return null;
  const code = probe.exitCodeKnown ? probe.exitCode ?? null : null;
  return probe.alive && (code === null || code === 259) ? null : taskExit(code, undefined, fallback);
}

/** Repair contradictory records from older versions on all read paths,
 * including the sidebar, without claiming to know a user stopped the job. */
export function normalizeTaskRecord(record: BackgroundTaskRecord, observedAt = Date.now()): BackgroundTaskRecord {
  if (record.status !== "running") return record;
  const code = typeof record.exitCode === "number" && Number.isInteger(record.exitCode)
    && record.exitCode !== 259 ? record.exitCode : null;
  if (code !== null || record.exitSignal || record.endedAt !== undefined) {
    return { ...record, ...taskExit(code, record.exitSignal, "exited", false, record.endedAt ?? observedAt) };
  }
  if (record.exitCode !== undefined || record.exitCodeKnown) return { ...record, exitCode: null, exitCodeKnown: false };
  return record;
}
