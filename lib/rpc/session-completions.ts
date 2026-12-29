import { BackgroundCompletions } from "../background-tasks/completion";
import type { AgentSessionLike } from "../pi-types";
import { scheduleRunningChange } from "../rpc-running-status";

/**
 * Keep completions outside the SDK follow-up queue until the foreground is
 * idle. An interrupt clears that queue and can span two foreground runs.
 */
export class SessionCompletions {
  readonly shells: BackgroundCompletions;
  private readonly notifications: Array<() => Promise<void>> = [];
  private holds = 0;
  private scheduled = false;
  private delivering = false;

  constructor(inner: AgentSessionLike, private readonly idle: () => boolean) {
    this.shells = new BackgroundCompletions(inner, () => !this.holds && !this.subagentsPending && idle());
  }

  get subagentsPending() { return this.notifications.length > 0 || this.delivering; }
  get active() { return this.shells.active || this.subagentsPending; }

  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (!--this.holds) this.flush();
    };
  }

  clear() {
    this.shells.clear();
    this.notifications.length = 0;
  }

  // TaskOutput may be awaiting the child's result in the very turn we
  // need to finish. Never make that result wait for notification delivery.
  enqueueSubagent(notify: () => Promise<void>) {
    this.notifications.push(notify);
    this.flush();
  }

  flush() {
    if (this.holds || this.delivering || this.scheduled) return;
    if (!this.notifications.length) return this.shells.flush();
    this.scheduled = true;
    setImmediate(async () => {
      this.scheduled = false;
      if (this.holds || !this.idle()) return;
      const notify = this.notifications.shift();
      if (!notify) return;
      this.delivering = true;
      try { await notify(); }
      catch (error) {
        console.warn("[pi-web] subagent completion delivery failed", error instanceof Error ? error.message : error);
      } finally {
        this.delivering = false;
        scheduleRunningChange();
        this.flush();
      }
    });
  }
}
