import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { basename } from "node:path";
import { createSecretStreamRedactor, redactTextSecrets, resolveSessionRuntimeEnv } from "../identities/env-runtime";
import { getBackgroundTaskManager, type StartManagedBackgroundTaskOptions } from "./manager";

const spawning = new AsyncLocalStorage<symbol>();
const children = channel("child_process");
const PREVIEW_BYTES = 64 * 1024;

/** Called synchronously, immediately before cancelling the current SDK request. */
export function preserveRunningShells(sessionId: string): void {
  getBackgroundTaskManager().preserveForeground(sessionId);
}

/**
 * Observe the SDK's own spawn, scoped to one approved tool invocation. Do not
 * reparse or replay the command. The SDK retains its timeout, shell prefix,
 * environment and normal process-tree cancellation until an explicit handoff.
 */
export async function runPreservableShell(
  options: StartManagedBackgroundTaskOptions,
  signal: AbortSignal,
  onUpdate: unknown,
  execute: (localSignal: AbortSignal, update: unknown) => Promise<unknown>,
): Promise<unknown> {
  const manager = getBackgroundTaskManager();
  const controller = new AbortController();
  const invocation = Symbol();
  const { secrets } = resolveSessionRuntimeEnv(options.sessionId, options.projectRoot);
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });

  let transferred = false;
  let finished = false;
  let release = () => {};
  let stopCapture = () => {};
  let handoff!: (value: unknown) => void;
  const transferredResult = new Promise<unknown>(resolve => { handoff = resolve; });
  const observe = (message: unknown) => {
    if (spawning.getStore() !== invocation) return;
    const child = (message as { process?: ChildProcess }).process;
    // The diagnostics event precedes spawn. Only claim the actual shell with
    // live output pipes, never a helper process or another concurrent call.
    child?.once("spawn", () => {
      if (finished || controller.signal.aborted || !child.pid || !child.stdout || !child.stderr) return;
      const name = basename(child.spawnfile).toLowerCase().replace(/\.exe$/, "");
      if (!(options.shell === "powershell" ? /^(?:powershell|pwsh)$/ : /^(?:bash|sh|zsh|dash)$/).test(name)) return;
      children.unsubscribe(observe);
      const startedAt = Date.now();
      let preview = Buffer.alloc(0);
      let sink: ((chunk: Buffer) => void) | undefined;
      const redactor = createSecretStreamRedactor(secrets, chunk => {
        if (sink) sink(chunk);
        else preview = Buffer.concat([preview, chunk]).subarray(-PREVIEW_BYTES);
      });
      const capture = (chunk: Buffer) => redactor.push(chunk);
      child.stdout!.on("data", capture);
      child.stderr!.on("data", capture);
      stopCapture = () => {
        child.stdout?.off("data", capture);
        child.stderr?.off("data", capture);
        redactor.flush();
      };
      release = manager.trackForeground(options.sessionId, () => {
        if (transferred || controller.signal.aborted || child.exitCode !== null || child.signalCode || child.killed) return;
        transferred = true;
        signal.removeEventListener("abort", cancel);
        release();
        const adoption = manager.startManagedBackgroundTask({
          ...options,
          command: redactTextSecrets(options.command, secrets),
          description: options.description && redactTextSecrets(options.description, secrets),
          fastExitMs: 0,
        }, {
          child, startedAt,
          takeOutput(write) {
            sink = write;
            if (preview.length) write(preview);
            preview = Buffer.alloc(0);
            return stopCapture;
          },
        });
        handoff(adoption.then(result => {
          if (result.completedFast) throw new Error("Shell exited during background handoff");
          const { id, pid, logPath, status } = result.task;
          return {
            content: [{ type: "text", text: `Background task ${id} (PID ${pid}): ${status}. See the background task monitor for output and Stop controls.` }],
            details: { backgroundTaskId: id, backgroundTaskPid: pid, backgroundTaskLogPath: logPath },
          };
        }).catch(error => {
          // A failed transfer must never leave an untracked job running.
          controller.abort(error);
          stopCapture();
          throw error;
        }));
      });
    });
  };
  const update = typeof onUpdate === "function"
    ? (...args: unknown[]) => { if (!transferred) return spawning.exit(() => onUpdate(...args)); }
    : onUpdate;
  children.subscribe(observe);
  try {
    const running = spawning.run(invocation, () => execute(controller.signal, update));
    return await Promise.race([running, transferredResult]);
  } finally {
    finished = true;
    children.unsubscribe(observe);
    release();
    signal.removeEventListener("abort", cancel);
    if (!transferred) stopCapture();
  }
}
