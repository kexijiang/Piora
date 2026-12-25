import { randomUUID } from "node:crypto";
import type { SSHSession } from "./session-manager";
import { readSSHSettings, seconds } from "./settings";

export interface SSHJob {
  id: string;
  state: "running" | "stopping" | "completed" | "failed" | "interrupted";
  startedAt: number;
  finishedAt?: number;
  timeout: number;
  exitCode?: number | null;
  error?: string;
  output: string;
  offset: number;
  truncated: boolean;
}

type RecordEntry = SSHJob & { cancel: AbortController };
const limit = 128 * 1024;
const store = Symbol.for("piora.ssh.jobs");

// The extension and Next routes can be loaded by separate module loaders.
// Both hold the same server-side terminal. Keep jobs with its lifetime.
function history(session: SSHSession) {
  const target = session as SSHSession & { [store]?: RecordEntry[] };
  if (!target[store]) {
    const entries: RecordEntry[] = [];
    let owner = session.ownerSessionId;
    session.subscribe(event => {
      if (event.type === "snapshot" && owner !== session.ownerSessionId) {
        entries.length = 0;
        owner = session.ownerSessionId;
      }
    });
    target[store] = entries;
  }
  return target[store];
}

function view(entry: RecordEntry, offset: number): SSHJob {
  const { cancel, output, ...fields } = entry;
  void cancel;
  const first = entry.offset - output.length;
  return { ...fields, output: output.slice(Math.max(0, offset - first)), truncated: offset < first };
}

export function listSSHJobs(session: SSHSession): SSHJob[] {
  return history(session).map(entry => view(entry, Math.max(0, entry.offset - 4096)));
}

function find(session: SSHSession, id: unknown) {
  const entry = history(session).find(item => item.id === id);
  if (!entry) throw new Error("SSH job not found in this terminal");
  return entry;
}

export function observeSSHJob(session: SSHSession, id: unknown, offset = 0): SSHJob {
  const entry = find(session, id);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.offset) throw new TypeError("Invalid output offset");
  return view(entry, offset);
}

export function cancelSSHJob(session: SSHSession, id: unknown) {
  const entry = find(session, id);
  if (entry.state === "running") {
    entry.state = "stopping";
    entry.cancel.abort();
  }
  return view(entry, 0);
}

export function startSSHJob(session: SSHSession, command: string, timeout?: number): SSHJob {
  if (typeof command !== "string" || !command.trim() || command.includes("\0") || command.length > 100_000) throw new TypeError("Invalid SSH command");
  const snapshot = session.snapshot();
  if (!snapshot.connected) throw new Error("SSH is disconnected");
  if (snapshot.busy) throw new Error("SSH terminal is busy");
  const entry: RecordEntry = {
    id: randomUUID(), startedAt: Date.now(), state: "running", cancel: new AbortController(),
    timeout: seconds(timeout ?? readSSHSettings().backgroundSeconds, 86400),
    output: "", offset: 0, truncated: false,
  };
  const entries = history(session);
  entries.unshift(entry);
  entries.splice(16);
  // A completed tool call may release its AbortSignal. Explicit job cancellation
  // uses this entry's controller, never whichever command happens to run next.
  void session.exec(command, {
    background: true, timeout: entry.timeout, signal: entry.cancel.signal,
    onData: data => {
      const text = data.toString("utf8");
      entry.offset += text.length;
      entry.output = (entry.output + text).slice(-limit);
    },
  }).then(result => {
    entry.exitCode = result.exitCode;
    entry.state = result.exitCode === 0 ? "completed" : "failed";
    entry.finishedAt = Date.now();
  }, error => {
    entry.error = error instanceof Error ? error.message : String(error);
    entry.state = entry.cancel.signal.aborted || /interrupted/i.test(entry.error) ? "interrupted" : "failed";
    entry.finishedAt = Date.now();
  });
  return view(entry, 0);
}
