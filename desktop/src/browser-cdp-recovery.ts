/** One outstanding recovery per tab. A probe may reset the debugger connection,
 * but must never replay input, navigate, or discard the user's page. */
export class BrowserCdpRecovery {
  private readonly strikes = new Set<string>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly probe: (tabId: string) => Promise<void>,
    private readonly changed: (tabId: string) => void,
    private readonly delayMs = 2_000,
  ) {}

  active(tabId: string) { return this.pending.has(tabId); }

  success(tabId: string) { this.strikes.delete(tabId); }

  timeout(tabId: string) {
    if (this.active(tabId)) return;
    if (!this.strikes.has(tabId)) {
      this.strikes.add(tabId);
      return;
    }
    this.schedule(tabId, this.delayMs);
    this.changed(tabId);
  }

  private schedule(tabId: string, delay: number) {
    const timer = setTimeout(async () => {
      if (this.pending.get(tabId) !== timer) return;
      try {
        await this.probe(tabId);
      } catch {
        if (this.pending.get(tabId) === timer) this.schedule(tabId, Math.min(30_000, delay * 2));
        return;
      }
      if (this.pending.get(tabId) !== timer) return;
      this.forget(tabId);
      this.changed(tabId);
    }, delay);
    timer.unref?.();
    this.pending.set(tabId, timer);
  }

  forget(tabId: string) {
    this.strikes.delete(tabId);
    clearTimeout(this.pending.get(tabId));
    this.pending.delete(tabId);
  }

  dispose() {
    for (const id of this.pending.keys()) this.forget(id);
    this.strikes.clear();
  }
}
