const MAX_PENDING_FILES = 4;
const MAX_PENDING_ENTRIES = 150_000;
const BUSY_RETRY_MS = 40;

// The reading worker owns the scanned metadata until SQLite commits it.
// Running bounded write batches between messages avoids cloning the graph
// or making the next interactive request wait behind a complete index build.
export class DeferredSessionIndexWrites {
  #jobs = new Map();
  #active;
  #cancelSchedule;
  #write;
  #failed;
  #busy;

  constructor(write, failed, busy) {
    this.#write = write;
    this.#failed = failed;
    this.#busy = busy;
  }

  get(key) {
    return this.#jobs.get(key);
  }

  delete(key) {
    if (this.#active?.key === key) {
      const { steps } = this.#active;
      this.#active = undefined;
      try { steps.return(); }
      catch (error) { this.#failed(error); }
    }
    this.#jobs.delete(key);
  }

  add(key, job) {
    this.#jobs.set(key, { ...job, waiting: true });
    let entries = 0;
    for (const item of this.#jobs.values()) entries += item.snapshot.pending.size;
    while (this.#jobs.size > 1 && (this.#jobs.size > MAX_PENDING_FILES || entries > MAX_PENDING_ENTRIES)) {
      const [oldest, item] = this.#jobs.entries().next().value;
      entries -= item.snapshot.pending.size;
      this.delete(oldest);
    }
    this.#schedule();
  }

  close() {
    this.#cancelSchedule?.();
    this.#cancelSchedule = undefined;
    if (this.#active) this.delete(this.#active.key);
    this.#jobs.clear();
  }

  #schedule(delay = 0) {
    if (this.#cancelSchedule || ![...this.#jobs.values()].some(job => job.waiting)) return;
    const advance = () => {
      this.#cancelSchedule = undefined;
      if (!this.#active) {
        const next = [...this.#jobs].find(([, job]) => job.waiting);
        if (!next) return;
        const [key, job] = next;
        this.#active = { key, job, steps: this.#write(job) };
      }
      const { key, job, steps } = this.#active;
      try {
        const result = steps.next();
        if (result.done) {
          this.#active = undefined;
          job.waiting = false;
          if (result.value) this.#jobs.delete(key);
        }
      } catch (error) {
        this.#active = undefined;
        if (this.#busy(error)) {
          this.#schedule(BUSY_RETRY_MS);
          return;
        }
        job.waiting = false;
        this.#failed(error);
      }
      this.#schedule();
    };
    if (delay) {
      const timer = setTimeout(advance, delay);
      this.#cancelSchedule = () => clearTimeout(timer);
    } else {
      const next = setImmediate(advance);
      this.#cancelSchedule = () => clearImmediate(next);
    }
  }
}
