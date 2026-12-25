import { useSyncExternalStore } from "react";

type Destination = {
  base: string;
  path: string;
  name: string;
  size: number;
  directory?: FileSystemDirectoryHandle;
  file?: File;
};

export interface Transfer extends Destination {
  id: number;
  direction: "upload" | "download";
  status: "waiting" | "running" | "conflict" | "done" | "failed" | "cancelled";
  transferred: number;
  overwrite: boolean;
  message?: string;
  localName?: string;
}

const limit = 100 * 1024 * 1024;
const controllers = new Map<number, AbortController>();
const listeners = new Set<() => void>();
let nextId = 0;
// Keep the queue in the renderer, outside tab and panel mount lifecycles. Each
// job captures the exact scope, SSH session, file and destination at admission.
let jobs: Transfer[] = [];

function update(next: Transfer[]) {
  let remaining = 64;
  jobs = next.filter(job => isActive(job) || remaining-- > 0);
  for (const notify of listeners) notify();
}

function patch(id: number, values: Partial<Transfer>) {
  update(jobs.map(job => job.id === id ? { ...job, ...values } : job));
}

export function isActive(job: Transfer) {
  return job.status === "waiting" || job.status === "running";
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
const snapshot = () => jobs;
export function useTransfers(base: string) {
  return useSyncExternalStore(subscribe, snapshot, snapshot).filter(job => job.base === base);
}

export function enqueueFile(input: Destination) {
  update([{ ...input, id: ++nextId, direction: input.file ? "upload" : "download", localName: input.directory?.name,
    status: "waiting", transferred: 0, overwrite: false }, ...jobs]);
  pump();
}

export function retryFile(id: number, overwrite = false) {
  patch(id, { status: "waiting", transferred: 0, overwrite, message: undefined });
  pump();
}

export function cancelFile(id: number) {
  const controller = controllers.get(id);
  if (controller) controller.abort();
  else patch(id, { status: "cancelled" });
}

export function forgetFile(id: number) {
  update(jobs.filter(job => job.id !== id || isActive(job)));
}

class Conflict extends Error {}

function pump() {
  if (controllers.size >= 2) return;
  const job = jobs.findLast(item => item.status === "waiting");
  if (!job) return;
  const controller = new AbortController();
  controllers.set(job.id, controller);
  patch(job.id, { status: "running" });
  void run(job, controller.signal).then(() => {
    patch(job.id, { status: "done", transferred: job.size, file: undefined, directory: undefined });
  }).catch((error: unknown) => {
    if (controller.signal.aborted) patch(job.id, { status: "cancelled" });
    else if (error instanceof Conflict) patch(job.id, { status: "conflict" });
    else patch(job.id, { status: "failed", message: error instanceof Error ? error.message : String(error) });
  }).finally(() => {
    controllers.delete(job.id);
    pump();
  });
}

function upload(job: Transfer, url: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.upload.onprogress = event => patch(job.id, { transferred: event.loaded });
    xhr.responseType = "json";
    xhr.onload = () => {
      if (xhr.status === 409 && xhr.response?.code !== "alreadyBound") return reject(new Conflict());
      if (xhr.status !== 200 || !xhr.response?.ok) return reject(new Error(xhr.response?.error || "HTTP " + xhr.status));
      resolve();
    };
    xhr.onabort = () => reject(signal.reason);
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.send(job.file);
  });
}

async function run(job: Transfer, signal: AbortSignal) {
  if (job.size > limit) throw new Error("100 MB max");
  const url = job.base + "&path=" + encodeURIComponent(job.path);
  if (job.direction === "upload") return upload(job, url.replace("/files?", "/files/upload?") + (job.overwrite ? "&overwrite=1" : ""), signal);

  const response = await fetch(url.replace("/files?", "/files/download?"), { signal, cache: "no-store" });
  if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || "HTTP " + response.status);
  const total = Number(response.headers.get("content-length") ?? job.size);
  patch(job.id, { size: total });
  let bytes = 0;
  const progress = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > limit) throw new Error("100 MB max");
      patch(job.id, { transferred: bytes });
      controller.enqueue(chunk);
    },
    flush() {
      if (bytes !== total) throw new Error("Incomplete transfer");
    },
  }));
  const dir = job.directory;
  if (dir) {
    try {
      if (!job.overwrite) {
        const exists = await dir.getFileHandle(job.name).catch(error => {
          if (error.name !== "NotFoundError") throw error;
        });
        if (exists) throw new Conflict();
      }
      signal.throwIfAborted();
      const handle = await dir.getFileHandle(job.name, { create: true });
      const writer = await handle.createWritable();
      await progress.pipeTo(writer, { signal });
    } catch (error) {
      await progress.cancel().catch(() => {});
      throw error;
    }
  } else {
    // Standard browser download when no local directory was explicitly selected.
    const blob = await new Response(progress).blob();
    signal.throwIfAborted();
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(blob);
    anchor.download = job.name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 60_000);
  }
}
