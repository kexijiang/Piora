import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { Session } from "node:inspector";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

type Mode = "full" | "omit-heavy" | "cache-plan";
const resolutionMs = 5;
const key = Symbol.for("piora.perf-diagnostic.v1");

function distribution(histogram: ReturnType<typeof monitorEventLoopDelay>) {
  const ms = (ns: number) => ns / 1e6;
  return { n: histogram.count, p50: ms(histogram.percentile(50)), p95: ms(histogram.percentile(95)), p99: ms(histogram.percentile(99)), max: ms(histogram.max) };
}

function snapshot() {
  return { at: Date.now(), t: performance.now(), cpu: process.cpuUsage(), memory: process.memoryUsage(), utilization: performance.eventLoopUtilization() };
}

function change(start: ReturnType<typeof snapshot>, end: ReturnType<typeof snapshot>) {
  const durationMs = end.t - start.t;
  const cpuMs = (end.cpu.user + end.cpu.system - start.cpu.user - start.cpu.system) / 1000;
  return {
    durationMs, cpuMs, cpuOneCorePct: 100 * cpuMs / durationMs,
    utilization: performance.eventLoopUtilization(end.utilization, start.utilization).utilization,
    rssBytes: end.memory.rss, heapUsedBytes: end.memory.heapUsed, heapTotalBytes: end.memory.heapTotal,
    rssDeltaBytes: end.memory.rss - start.memory.rss,
    heapUsedDeltaBytes: end.memory.heapUsed - start.memory.heapUsed,
  };
}

function command(profiler: Session, method: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => (profiler.post as (method: string, callback: (error: Error | null, result: Record<string, unknown>) => void) => void)(method, (error, result) => error ? reject(error) : resolve(result)));
}

type Phase = {
  name: string;
  start: ReturnType<typeof snapshot>;
  histogram: ReturnType<typeof monitorEventLoopDelay>;
  intervalHistogram: ReturnType<typeof monitorEventLoopDelay>;
  timer: ReturnType<typeof setInterval>;
  profiler?: Session;
};

type Diagnostic = { mode: Mode; phase?: Phase; stream?: WriteStream; cache: Map<string, unknown>; closers: Map<string, Set<() => void>> };
const host = globalThis as typeof globalThis & { [key]?: Diagnostic };

function getDiagnostic() {
  return host[key] ??= { mode: "full", cache: new Map(), closers: new Map() };
}

export function trackPerfStream(sessionId: string, close: () => void) {
  if (!process.env.PIORA_PERF_SERVER_DIR) return () => {};
  const state = getDiagnostic();
  let registered = state.closers.get(sessionId);
  if (!registered) state.closers.set(sessionId, registered = new Set());
  const closers = registered;
  closers.add(close);
  return () => {
    closers.delete(close);
    if (!closers.size && state.closers.get(sessionId) === closers) state.closers.delete(sessionId);
  };
}

export function serverPerfMode(): Mode {
  return process.env.PIORA_PERF_SERVER_DIR ? getDiagnostic().mode : "full";
}

export async function serverPerfCache<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (serverPerfMode() !== "cache-plan") return load();
  const cached = getDiagnostic().cache;
  if (cached.has(key)) return structuredClone(cached.get(key)) as T;
  const value = await load();
  cached.set(key, structuredClone(value));
  return value;
}

export function serverPerfRecord(type: string, fields: Record<string, unknown> = {}) {
  if (!process.env.PIORA_PERF_SERVER_DIR) return;
  const { phase, stream, mode } = getDiagnostic();
  if (stream) stream.write(JSON.stringify({ type, at: Date.now(), monoMs: performance.now(), pid: process.pid, phase: phase?.name, mode, ...fields }) + "\n");
}

export function serverPerfDuration(type: string, start: number, fields: Record<string, unknown> = {}) {
  serverPerfRecord(type, { ms: performance.now() - start, ...fields });
}

export async function serverPerfControl(body: { action?: string; phase?: string; profile?: boolean; mode?: Mode; sessionId?: string }) {
  const directory = process.env.PIORA_PERF_SERVER_DIR;
  if (!directory) throw new Error("Missing diagnostic folder");
  const state = getDiagnostic();
  if (!state.stream) {
    await mkdir(directory, { recursive: true });
    state.stream = createWriteStream(join(directory, "server-" + process.pid + ".jsonl"), { flags: "a" });
    state.stream.on("error", error => console.error("[perf-diagnostic]", error));
  }
  if (body.action === "disconnect") {
    if (!body.sessionId || !/^[\da-f-]{36}$/i.test(body.sessionId)) throw new Error("Invalid fixture session ID");
    const closers = [...(state.closers.get(body.sessionId) ?? [])];
    const disconnectedAt = Date.now();
    for (const close of closers) close();
    serverPerfRecord("test-disconnect", { sessionId: body.sessionId, disconnectedAt, count: closers.length });
    return { disconnectedAt, streamsEnded: closers.length };
  }
  if (body.action === "mode") {
    if (!["full", "omit-heavy", "cache-plan"].includes(body.mode ?? "")) throw new Error("Invalid diagnostic mode");
    state.mode = body.mode!;
    serverPerfRecord("mode-change");
  }
  if (body.action === "start") {
    const name = body.phase;
    if (!name || !/^[a-z0-9-]{1,60}$/i.test(name) || state.phase) throw new Error("Invalid phase or a phase is already running");
    let profiler: Session | undefined;
    if (body.profile) {
      profiler = new Session();
      profiler.connect();
      await command(profiler, "Profiler.enable");
      await command(profiler, "Profiler.start");
    }
    const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
    const intervalHistogram = monitorEventLoopDelay({ resolution: resolutionMs });
    histogram.enable();
    intervalHistogram.enable();
    const start = snapshot();
    let previous = start;
    const timer = setInterval(() => {
      const current = snapshot();
      serverPerfRecord("interval", { ...change(previous, current), eventLoopMs: distribution(intervalHistogram) });
      intervalHistogram.reset();
      previous = current;
    }, 1000).unref();
    state.phase = { name, start, histogram, intervalHistogram, timer, profiler };
    serverPerfRecord("phase-start", { resolutionMs, parallelism: availableParallelism(), start });
  }
  if (body.action === "stop") {
    const phase = state.phase;
    if (!phase || phase.name !== body.phase) throw new Error("Phase mismatch");
    const end = snapshot();
    clearInterval(phase.timer);
    phase.histogram.disable();
    phase.intervalHistogram.disable();
    const result = { phase: phase.name, start: phase.start, end, pid: process.pid, resolutionMs, parallelism: availableParallelism(), ...change(phase.start, end), eventLoopMs: distribution(phase.histogram) };
    serverPerfRecord("phase-stop", result);
    state.phase = undefined;
    state.cache.clear();
    if (phase.profiler) {
      const profile = await command(phase.profiler, "Profiler.stop");
      phase.profiler.disconnect();
      await writeFile(join(directory, "server-" + phase.name + "-" + process.pid + ".cpuprofile"), JSON.stringify(profile.profile));
    }
    return result;
  }
  return { pid: process.pid, phase: state.phase?.name, mode: state.mode, agentDirConfigured: Boolean(process.env.PI_CODING_AGENT_DIR) };
}
