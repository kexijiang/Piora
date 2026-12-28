/** Keep just the newest explicit navigation until the main renderer receives it. */
export class SessionNavigation {
  private serial = 0;
  private pending?: { sessionId: string; serial: number } | undefined;

  constructor(private readonly deliver: (id: string, serial: number) => void) {}

  open(sessionId: string) {
    this.pending = { sessionId, serial: ++this.serial };
    this.ready();
  }

  ready() {
    const request = this.pending;
    if (!request) return;
    // A renderer can disappear between the window check and send. Its next
    // subscription will signal readiness again and receive the pending ID.
    try { this.deliver(request.sessionId, request.serial); } catch { /* keep pending */ }
  }

  acknowledge(serial: number) {
    if (this.pending?.serial === serial) this.pending = undefined;
  }
}
