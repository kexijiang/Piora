import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hasPendingApplicationRestore } from "../app-backup-state.ts";
import { databasePath, transact, write } from "./database.ts";
import { claim, finish, linkSession, queue, recover, renew, type StepResult, LEASE_MS } from "./runs.ts";
import type { Run } from "./types.ts";

export interface Execution {
  run: Run;
  signal: AbortSignal;
  link: (session: { sessionId: string; commandId?: string }) => void;
}
export type Performer = (args: Execution) => Promise<StepResult>;
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000) || "Unknown error";
}

/** No live handles in the durable state. Every process must claim each queued step atomically. */
export class StudioRunner {
  private readonly active = new Map<string, AbortController>();
  private readonly perform: Performer;
  private readonly onTick: () => Promise<void>;
  private readonly onPending?: () => Promise<void>;
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private scheduled = false;
  private disposed = false;
  constructor(perform: Performer, onTick: () => Promise<void> = async () => {}, onPending?: () => Promise<void>) {
    this.perform = perform;
    this.onTick = onTick;
    this.onPending = onPending;
  }

  start() {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => this.tick(), 15_000);
    this.timer.unref?.();
    void this.tick();
  }
  async tick() {
    if (this.disposed || this.ticking || !existsSync(databasePath()) || hasPendingApplicationRestore()) return;
    this.ticking = true;
    try {
      write(db => recover(db));
      this.wake();
      await this.onTick();
      this.wake();
    } catch (error) {
      console.error("[studio] background check:", errorText(error));
    } finally {
      this.ticking = false;
    }
  }
  cancel(key: string) {
    this.active.get(key)?.abort();
  }
  stop() {
    this.disposed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.active.values()) controller.abort();
  }
  wake() {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    setImmediate(async () => {
      this.scheduled = false;
      if (this.disposed || this.active.size >= 3 || hasPendingApplicationRestore()) return;
      // Completing one task or releasing a review should immediately unblock
      // the next receipt. No filesystem observation on this fast path.
      try {
        if (this.onPending && transact(db=>db.prepare("SELECT 1 FROM relay_queue LIMIT 1").get())) await this.onPending();
      } catch (error) {
        console.error("[studio] handoff:",errorText(error));
      }
      if (this.disposed || this.active.size >= 3 || hasPendingApplicationRestore()) return;
      try {
        for (const key of transact(db => queue(db))) {
          if (this.active.size >= 3) break;
          if (this.active.has(key)) continue;
          const owner = randomUUID();
          let run: Run | undefined;
          try {
            run = write(db => claim(db, key, owner));
          } catch (error) {
            // A bad queue item must not prevent independent work from starting.
            console.error("[studio] claim:", errorText(error));
            continue;
          }
          // Claim may have quietly completed a chain of conditional steps.
          // Rescan, including the next eligible row, even without execute().
          if (!run) { this.wake(); continue; }
          const controller = new AbortController();
          this.active.set(run.id, controller);
          void this.execute(run, owner, controller).catch(error => console.error("[studio] checkpoint:", errorText(error)))
            .finally(() => { this.active.delete(run.id); this.wake(); });
        }
      } catch (error) {
        console.error("[studio] queue:", errorText(error));
      }
    });
  }

  private async execute(run: Run, owner: string, controller: AbortController) {
    const { signal } = controller;
    const pulse = setInterval(() => {
      try {
        if (!write(db => renew(db, run.id, owner))) controller.abort();
      } catch {
        controller.abort();
      }
    }, LEASE_MS / 4);
    pulse.unref?.();
    const link: Execution["link"] = (session) => {
      signal.throwIfAborted();
      write(db => linkSession(db, run.id, owner, session));
    };
    try {
      let result: StepResult;
      try {
        result = await this.perform({ run, signal, link });
        signal.throwIfAborted();
      } catch (error) {
        result = { output: "", proofs: [], error: errorText(error), unknown: signal.aborted };
      }
      try {
        write(db => finish(db, run.id, owner, result));
      } catch (error) {
        // The first transaction rolled back, including any app table row. Record
        // the failure now if possible. Only a human may retry an external action.
        write(db => finish(db, run.id, owner, {
          output: "", proofs: [], error: errorText(error),
          unknown: run.app.spec.steps[run.cursor]?.kind !== "record",
        }));
      }
    } finally {
      clearInterval(pulse);
    }
  }
}
