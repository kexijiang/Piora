import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname } from "node:path";
import type { DesktopAction, DesktopBackend, DesktopCapture, DesktopWindow } from "./contracts";
import { prepareNativeHelper } from "./native-helper";

type WireCapture = Omit<DesktopCapture, "image"> & { image: string };

/** One private, sequential child per active backend. Closing it cancels a
 * blocked UIA provider/PrintWindow without blocking Node's event loop. */
export class NativeDesktopBackend implements DesktopBackend {
  private child?: ChildProcessWithoutNullStreams;
  private exited?: Promise<void>;
  private starting?: { abort: AbortController; done: Promise<void> };
  private busy = false;

  connected() { return !!this.child; }

  async connect(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (process.platform !== "win32") throw new Error("Native computer control requires Windows.");
    if (this.busy || this.starting) throw new Error("A desktop operation is already running.");
    if (this.child) return;
    const abort = new AbortController();
    const done = this.open(signal ? AbortSignal.any([signal, abort.signal]) : abort.signal);
    this.starting = { abort, done };
    try { await done; }
    finally { this.starting = undefined; }
  }

  private async open(signal: AbortSignal) {
    const helper = await prepareNativeHelper(signal);
    let child: ChildProcessWithoutNullStreams;
    try {
      signal.throwIfAborted();
      child = spawn(helper.executable, [], {
        cwd: dirname(helper.executable), windowsHide: true, shell: false, stdio: "pipe",
      });
    } catch (error) {
      await helper.cleanup();
      throw error;
    }
    this.child = child;
    child.stderr.resume();
    child.stdout.setEncoding("utf8");
    child.stdin.on("error", () => child.kill());
    this.exited = new Promise<void>(resolve => child.once("close", () => {
      if (this.child === child) this.child = undefined;
      resolve();
    })).then(helper.cleanup);
    // Child exit may precede the owner's close. Preserve errors for that call.
    void this.exited.catch(() => {});
    try { await this.request({ op: "connect" }, signal); }
    catch (error) {
      child.kill();
      await this.exited;
      throw error;
    }
  }

  list(signal?: AbortSignal): Promise<DesktopWindow[]> {
    return this.request({ op: "list" }, signal);
  }

  windows(appId: string, signal?: AbortSignal): Promise<DesktopWindow[]> {
    return this.request({ op: "windows", appId }, signal);
  }

  async capture(target: DesktopWindow, signal?: AbortSignal): Promise<DesktopCapture> {
    const frame = await this.request<WireCapture>({ op: "capture", target }, signal);
    return { ...frame, image: Buffer.from(frame.image, "base64") };
  }

  async act(target: DesktopWindow, geometry: string, action: DesktopAction, signal?: AbortSignal): Promise<void> {
    await this.request({ op: "act", target, geometry, action }, signal);
  }

  async close(): Promise<void> {
    const startup = this.starting;
    startup?.abort.abort();
    const child = this.child;
    this.child = undefined;
    child?.kill();
    await startup?.done.catch(() => {});
    // Aborting an operation already detached the child. Still wait until its
    // process and streams close before telling the caller cleanup is done.
    await this.exited;
  }

  private async request<T>(payload: { op: string; appId?: string; target?: DesktopWindow; geometry?: string; action?: DesktopAction }, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const child = this.child;
    if (!child) throw new Error("Native desktop helper is not connected.");
    if (this.busy) throw new Error("A desktop operation is already running.");
    const line = JSON.stringify(payload) + "\n";
    this.busy = true;
    try {
      return await new Promise<T>((resolve, reject) => {
        let output = "";
        const cleanup = () => {
          clearTimeout(timer);
          child.stdout.off("data", onData);
          child.off("error", onClose);
          child.off("close", onClose);
          signal?.removeEventListener("abort", onAbort);
        };
        const terminate = (message: string) => {
          cleanup();
          if (this.child === child) this.child = undefined;
          child.kill();
          reject(new Error(message));
        };
        const onData = (chunk: string) => {
          output += chunk;
          if (output.length > 70_000_000) return terminate("Window capture too large. Resize the window.");
          if (!chunk.includes("\n")) return;
          try {
            const response = JSON.parse(output) as { error?: string; value: T };
            cleanup();
            if (response.error) reject(new Error(response.error));
            else resolve(response.value);
          } catch { terminate("Invalid desktop helper response. Observe again before acting."); }
        };
        const onAbort = () => terminate("Desktop operation cancelled. Check the result before continuing.");
        const onClose = () => terminate("Windows desktop helper stopped. Check .NET Framework and UI Automation availability.");
        const timer = setTimeout(() => terminate("Desktop operation timed out. Observe again before acting."), 20_000);
        child.once("error", onClose);
        child.once("close", onClose);
        child.stdout.on("data", onData);
        signal?.addEventListener("abort", onAbort, { once: true });
        child.stdin.write(line);
      });
    } finally { this.busy = false; }
  }
}
