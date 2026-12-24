export type BackgroundTaskStatus =
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "exited"
  | "interrupted";

export type BackgroundTaskSource = "managed" | "detected";

export type BackgroundTaskShell = "bash" | "powershell";

export type BackgroundTaskLogMode = "managed" | "redirected" | "unavailable";

export interface BackgroundTaskRecord {
  id: string;
  sessionId: string;
  toolCallId?: string;
  source: BackgroundTaskSource;
  shell: BackgroundTaskShell;
  command: string;
  description?: string;
  cwd: string;
  pid: number;
  msysPid?: number;
  pgid?: number;
  /** OS-level creation token (Win32 FILETIME string or POSIX start token) to prevent PID reuse mismatches. */
  processStartTime?: string;
  /** Verified tree members still outstanding after a partial Windows stop. */
  stopTargets?: { pid: number; processStartTime: string }[];
  status: BackgroundTaskStatus;
  startedAt: number;
  endedAt?: number;
  exitCode?: number | null;
  exitCodeKnown?: boolean;
  exitSignal?: string;
  logPath?: string;
  stderrLogPath?: string;
  logMode: BackgroundTaskLogMode;
  dismissed?: boolean;
  revision: number;
}

export interface TaskLogTarget {
  stream: "stdout" | "stderr" | "both" | "tee";
  path: string;
  partial?: boolean;
}

export interface BackgroundTaskSummary extends BackgroundTaskRecord {
  redirects?: TaskLogTarget[];
  tailPreview?: string;
  logSize?: number;
  canStop: boolean;
  canViewFullLog: boolean;
}

export interface SessionBackgroundTasksSummary {
  sessionId: string;
  runningCount: number;
  totalVisibleCount: number;
  earliestStartedAt?: number;
}

export interface BackgroundTaskChangesPayload {
  bgTasksRefreshEpoch: string;
  bgTasksRefreshCursor: number;
  bgTaskChanges: string[];
  bgTasksRefreshReset?: boolean;
}

export interface BackgroundTaskOutputSlice {
  taskId: string;
  status: BackgroundTaskStatus;
  exitCode?: number | null;
  exitCodeKnown?: boolean;
  logMode: BackgroundTaskLogMode;
  content: string;
  offset: number;
  nextOffset: number;
  size: number;
  truncated: boolean;
  tooLarge?: boolean;
}

export function isBackgroundTaskTerminal(status: BackgroundTaskStatus): boolean {
  return status !== "running";
}
