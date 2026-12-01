import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

interface PendingJob {
  resolve(result: unknown): void;
  reject(error: Error): void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

type ReadWorkerMessage = { id: number; result?: unknown; error?: { message: string; code?: string } }
  | { checkpoint: string };

class ReadWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingJob | null>();
  private readonly checkpoints = new Map<string, boolean>();
  private sequence = 0;
  private closing = false;
  failed = false;

  constructor() {
    const root = process.env.PIORA_WEB_RUNTIME_ROOT?.trim() || process.cwd();
    const directory = root.endsWith(".asar") ? root + ".unpacked" : root;
    const entry = join(directory, "lib", "read-runtime", "worker.mjs");
    if (!existsSync(entry)) throw new Error("Local read worker is missing");
    // The entry is staged alongside the runtime and is resolved by Node.
    this.worker = Reflect.construct(Worker, [pathToFileURL(entry)]) as Worker;
    this.worker.on("message", (message: ReadWorkerMessage) => {
      if ("checkpoint" in message) {
        this.scheduleCheckpoint(message.checkpoint);
        return;
      }
      const { id, result, error } = message;
      const request = this.take(id);
      if (error) request?.reject(Object.assign(new Error(error.message), { code: error.code }));
      else request?.resolve(result);
    });
    this.worker.once("error", (error) => this.fail(error instanceof Error ? error : new Error(String(error))));
    this.worker.once("exit", (code) => this.fail(new Error("Local read worker exited (" + code + ")")));
    this.worker.unref();
  }

  async close(): Promise<void> {
    this.closing = true;
    try { if (!this.failed) await this.run("closeIndexes", {}); }
    finally { await this.worker.terminate(); }
  }

  private scheduleCheckpoint(dbPath: string): void {
    if (this.closing || this.failed) return;
    if (this.checkpoints.has(dbPath)) {
      this.checkpoints.set(dbPath, true);
      return;
    }
    this.checkpoints.set(dbPath, false);
    void Promise.resolve()
      .then(() => {
        if (!this.closing && !this.failed) return readInWorker("sessionIndexCheckpoint", { dbPath });
      })
      .catch(() => {})
      .finally(() => {
        const again = this.checkpoints.get(dbPath);
        this.checkpoints.delete(dbPath);
        if (again) this.scheduleCheckpoint(dbPath);
      });
  }

  private take(id: number): PendingJob | undefined {
    const request = this.pending.get(id);
    this.pending.delete(id);
    if (request?.onAbort) request.signal?.removeEventListener("abort", request.onAbort);
    if (!this.pending.size) this.worker.unref();
    return request ?? undefined;
  }

  private fail(error: Error): void {
    this.failed = true;
    for (const id of this.pending.keys()) this.take(id)?.reject(error);
  }

  run<Result>(operation: string, data: object, signal?: AbortSignal): Promise<Result> {
    if (this.failed) return Promise.reject(new Error("Local read worker is unavailable"));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.pending.size >= 128) return Promise.reject(new Error("Local read queue is full"));
    const id = ++this.sequence;
    const cancel = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    return new Promise<Result>((resolve, reject) => {
      const onAbort = signal && (() => {
        Atomics.store(cancel, 0, 1);
        this.pending.set(id, null);
        reject(signal.reason);
      });
      this.pending.set(id, { resolve: (value) => resolve(value as Result), reject, signal, onAbort });
      if (onAbort) signal?.addEventListener("abort", onAbort, { once: true });
      this.worker.ref();
      try { this.worker.postMessage({ id, operation, data, cancel }); }
      catch (error) { this.take(id); reject(error); }
    });
  }
}

type HistoryChannel = "interactive" | "background";
const backgroundOperations = new Set([
  "prefetchPage", "catalogList", "catalogSnapshot", "sessionStats", "sessionTranscript", "sessionIndexCheckpoint",
]);

declare global {
  var __pioraReadWorker: Partial<Record<HistoryChannel, ReadWorker>> | undefined;
  var __pioraFileReadWorker: ReadWorker | undefined;
}

export function readInWorker<Result>(operation: string, data: object, signal?: AbortSignal): Promise<Result> {
  if (operation.startsWith("file")) {
    if (!globalThis.__pioraFileReadWorker || globalThis.__pioraFileReadWorker.failed) globalThis.__pioraFileReadWorker = new ReadWorker();
    return globalThis.__pioraFileReadWorker.run<Result>(operation, data, signal);
  }
  const workers = globalThis.__pioraReadWorker ??= {};
  const channel = backgroundOperations.has(operation) ? "background" : "interactive";
  let worker = workers[channel];
  if (!worker || worker.failed) worker = workers[channel] = new ReadWorker();
  return worker.run<Result>(operation, data, signal);
}

export async function closeReadWorkers(): Promise<void> {
  const workers = [globalThis.__pioraReadWorker?.interactive, globalThis.__pioraReadWorker?.background, globalThis.__pioraFileReadWorker];
  globalThis.__pioraReadWorker = undefined;
  globalThis.__pioraFileReadWorker = undefined;
  await Promise.all(workers.map(worker => worker?.close()));
}
