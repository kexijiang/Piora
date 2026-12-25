import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ProcessHandleTracker, ProcessProbeResult } from "./process-probe";

type Identity = { pid: number; processStartTime?: string };
type Pinned = { pid: number; processStartTime: string };
export type StopResult = {
  ok: boolean; alreadyExited?: boolean; observed?: ProcessProbeResult; error?: string; remaining?: Pinned[];
};

// Keep a kernel handle for each observed member across taskkill and final
// verification. A PID alone is not a process identity.
export async function windowsChildren() {
  const { load, struct, array, sizeof, offsetof } = await import("koffi");
  const kernel = load("kernel32.dll");
  const snapshot = kernel.func("intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)");
  const first = kernel.func("int __stdcall Process32FirstW(intptr_t handle, void *entry)");
  const next = kernel.func("int __stdcall Process32NextW(intptr_t handle, void *entry)");
  const close = kernel.func("int __stdcall CloseHandle(intptr_t handle)");
  const layout = struct({
    size: "uint32_t", usage: "uint32_t", pid: "uint32_t", heap: "uintptr_t", moduleId: "uint32_t",
    threads: "uint32_t", parent: "uint32_t", priority: "int32_t", flags: "uint32_t", name: array("uint16_t", 260),
  });
  const entry = Buffer.alloc(sizeof(layout));
  entry.writeUInt32LE(entry.length);
  const children = new Map<number, number[]>();
  const handle = snapshot(0x2, 0); // TH32CS_SNAPPROCESS
  if (!handle || handle === -1 || handle === BigInt(-1)) throw new Error("Cannot inspect the process tree.");
  try {
    if (!first(handle, entry)) throw new Error("Cannot enumerate the process tree.");
    do {
      const parent = entry.readUInt32LE(offsetof(layout, "parent"));
      const pid = entry.readUInt32LE(offsetof(layout, "pid"));
      const list = children.get(parent) ?? [];
      list.push(pid);
      children.set(parent, list);
    } while (next(handle, entry));
    return children;
  } finally { close(handle); }
}

const run = promisify(execFile);
export async function taskkill(pid: number, force: boolean) {
  await run("taskkill", [...(force ? ["/F"] : []), "/T", "/PID", String(pid)], { windowsHide: true, timeout: 8000 });
}

export async function stopWindowsTree(
  roots: Identity[], force: boolean,
  api: {
    open(pid: number, expected?: string): Promise<ProcessHandleTracker | null>;
    protectedPid(pid: number): boolean;
    children: typeof windowsChildren;
    stop: typeof taskkill;
  },
): Promise<StopResult> {
  const pinned = new Map<number, ProcessHandleTracker>();
  try {
    let observed: ProcessProbeResult | undefined;
    const attach = async (identity: Identity, parentStart?: string) => {
      const { pid, processStartTime } = identity;
      if (pinned.has(pid)) return;
      if (api.protectedPid(pid)) throw new Error("Refused to stop a Piora host process.");
      const tracker = await api.open(pid, processStartTime);
      if (!tracker) throw new Error(`Cannot verify process identity (PID ${pid}).`);
      const state = tracker.check();
      if (state.alive === false) {
        observed ??= state;
        tracker.close();
        return;
      }
      if (state.alive !== true || !tracker.processStartTime || (!parentStart && !processStartTime)
        || (processStartTime && tracker.processStartTime !== processStartTime)
        || (parentStart && BigInt(tracker.processStartTime) < BigInt(parentStart))) {
        tracker.close();
        throw new Error(`Cannot verify process identity (PID ${pid}).`);
      }
      pinned.set(pid, tracker);
    };
    for (const root of roots) await attach(root);
    if (!pinned.size) return { ok: true, alreadyExited: true, observed };
    const children = await api.children();
    // Map iteration visits newly pinned descendants as well.
    for (const [pid, tracker] of pinned) {
      for (const child of children.get(pid) ?? []) await attach({ pid: child }, tracker.processStartTime);
    }
    for (const { pid } of roots) {
      const root = pinned.get(pid);
      if (root?.check().alive !== true) continue;
      try { await api.stop(pid, force); } catch { /* verify the handle below */ }
      if (!force && root.check().alive === true) {
        try { await api.stop(pid, true); } catch { /* return surviving identities */ }
      }
    }
    const remaining: Pinned[] = [];
    for (const [pid, tracker] of pinned) {
      if (tracker.check().alive !== false) remaining.push({ pid, processStartTime: tracker.processStartTime! });
    }
    return remaining.length
      ? { ok: false, remaining, error: `Could not confirm exit of PID(s) ${remaining.map(p => p.pid).join(", ")}.` }
      : { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    for (const tracker of pinned.values()) tracker.close();
  }
}
