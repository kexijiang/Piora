import type { DesktopAction, DesktopBackend, DesktopCapture, DesktopWindow, RequestConsent } from "./contracts";
import { dshResult } from "./dsh-program";
import { DshSession } from "./dsh-session";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function windows(text: string, appId?: string): DesktopWindow[] {
  const rows = dshResult(text);
  if (!Array.isArray(rows)) throw new Error("Invalid DSH window list.");
  return rows.map(row => {
    if (!record(row) || typeof row.appId !== "string" || !row.appId || typeof row.appName !== "string") {
      throw new Error("Invalid DSH application.");
    }
    if (!appId) return { appId: row.appId, appName: row.appName, title: "", windowId: "" };
    if (row.appId !== appId || typeof row.windowId !== "string" || !row.windowId || typeof row.title !== "string") {
      throw new Error("Invalid DSH window.");
    }
    return { appId, appName: row.appName, windowId: row.windowId, title: row.title };
  });
}

/** One isolated DSH profile per connection. Only WindowSession owns this instance. */
export class DshDesktopBackend implements DesktopBackend {
  private readonly session: DshSession;
  private last?: { appId: string; windowId: string; geometry: string; width: number; height: number };

  constructor(consent: RequestConsent) {
    this.session = new DshSession(consent);
  }

  connect(signal?: AbortSignal) { return this.session.connect(signal); }
  connected() { return this.session.connected(); }

  async list(signal?: AbortSignal) {
    this.last = undefined;
    return windows((await this.session.run({ kind: "list" }, signal)).text);
  }

  async windows(appId: string, signal?: AbortSignal) {
    this.last = undefined;
    return windows((await this.session.run({ kind: "windows", appId }, signal)).text, appId);
  }

  async capture({ appId, windowId }: DesktopWindow, signal?: AbortSignal): Promise<DesktopCapture> {
    this.last = undefined;
    const { text, images } = await this.session.run({ kind: "capture", appId, windowId }, signal);
    const frame = dshResult(text);
    if (!record(frame) || typeof frame.geometry !== "string" || !frame.geometry ||
        typeof frame.width !== "number" || typeof frame.height !== "number" ||
        ![frame.width, frame.height].every(n => Number.isSafeInteger(n) && n > 0) ||
        images.length !== 1 || !/^image\/(png|jpeg|webp)$/.test(images[0].mimeType) ||
        typeof images[0].data !== "string" || !images[0].data) throw new Error("Invalid DSH screenshot.");
    // DSH accepts pixels of the last returned screenshot, not native desktop
    // coordinates. Use the provider's encoded size, even on a high DPI display.
    this.last = { appId, windowId, geometry: frame.geometry, width: frame.width, height: frame.height };
    return { image: Buffer.from(images[0].data, "base64"), geometry: frame.geometry, width: frame.width, height: frame.height,
      title: typeof frame.title === "string" ? frame.title : undefined };
  }

  async act({ appId, windowId }: DesktopWindow, geometry: string, action: DesktopAction, signal?: AbortSignal) {
    const last = this.last;
    this.last = undefined;
    if (!last || last.appId !== appId || last.windowId !== windowId || last.geometry !== geometry) {
      throw new Error("Stale DSH window. Observe again before acting.");
    }
    if (action.kind === "invoke") throw new Error("DSH does not expose native control references.");
    if (action.kind === "scroll" && action.amount > 10) throw new Error("DSH scroll accepts at most 10 lines.");
    if (action.kind === "click" && action.button === "right" && action.count !== 1) throw new Error("DSH requires a single right click.");
    const { text } = await this.session.run({ kind: "act", ...last, action }, signal);
    const result = dshResult(text);
    if (!record(result) || result.dispatched !== true) throw new Error("DSH did not confirm input dispatch. Observe again.");
  }

  close() {
    this.last = undefined;
    return this.session.close();
  }
}
