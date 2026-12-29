import { randomUUID } from "node:crypto";
import type { ComputerBackend } from "./backends";

/** Only this projection reaches the desktop strip. No run ID, title, path,
 * arguments, screenshot, model response or arbitrary provider diagnostics. */
export interface ComputerActivity {
  controlId: string;
  sessionId?: string;
  backend: ComputerBackend;
  app?: string;
  phase: "working" | "waiting" | "consent" | "paused" | "observe";
  steps: number;
  handoff?: boolean;
}

export class ComputerActivityConflict extends Error {
  readonly code = "COMPUTER_ACTIVITY_CONFLICT";
  constructor() { super("Computer control changed. Refresh the control status."); }
}

export class ComputerActivityTracker {
  private value?: ComputerActivity;
  private listeners = new Set<(activity: ComputerActivity | null) => void>();
  private wake?: () => void;
  private gate?: Promise<void>;

  get current() { return this.value ?? null; }
  get paused() { return !!this.gate; }

  subscribe(listener: (activity: ComputerActivity | null) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private publish(value?: ComputerActivity) {
    this.value = value;
    for (const listener of this.listeners) {
      try { listener(this.current); } catch { this.listeners.delete(listener); }
    }
  }

  start(backend: ComputerBackend, sessionId?: string) {
    this.publish({ backend, controlId: randomUUID(), steps: 0, phase: "waiting",
      ...(/^[a-z0-9_-]{1,128}$/i.test(sessionId ?? "") ? { sessionId } : {}) });
  }

  update(change: Partial<Pick<ComputerActivity, "phase" | "app" | "steps">>) {
    if (this.value && !this.paused) this.publish({ ...this.value, ...change });
  }

  setPaused(controlId: string, pause: boolean, handoff = false) {
    if (!this.value || this.value.controlId !== controlId || this.value.backend === "legacy" || pause === this.paused) {
      throw new ComputerActivityConflict();
    }
    if (pause) {
      this.gate = new Promise<void>(resolve => { this.wake = resolve; });
    } else this.unlock();
    // A delayed resume from an earlier pause must not resume a later pause.
    this.publish({ ...this.value, controlId: randomUUID(), phase: pause ? "paused" : "observe", handoff: pause && handoff || undefined });
  }

  private unlock() {
    this.wake?.();
    this.gate = this.wake = undefined;
  }

  end() {
    this.unlock();
    if (this.value) this.publish();
  }

  /** Called for an interrupted step, never to queue an input for later. */
  async interrupted(signal?: AbortSignal): Promise<never> {
    await this.waitForUser(signal);
    throw new Error("The user paused desktop control. A previous input may have been sent. Observe the application again and verify its current state before any action. Do not replay the interrupted step.");
  }

  async waitForUser(signal?: AbortSignal) {
    const gate = this.gate;
    signal?.throwIfAborted();
    if (gate && signal) {
      await new Promise<void>((resolve, reject) => {
        const cancelled = () => reject(signal.reason);
        signal.addEventListener("abort", cancelled, { once: true });
        void gate.then(() => {
          signal.removeEventListener("abort", cancelled);
          resolve();
        });
      });
    } else if (gate) await gate;
    signal?.throwIfAborted();
    if (!this.value) throw new Error("Computer control ended.");
  }
}
