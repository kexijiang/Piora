import { randomInt } from "node:crypto";
import { once } from "node:events";

/**
 * Bind once, without the race between a separate "is free" probe and listen.
 * Some Windows hosts assign port 2049 to listen(0). The OS accepts it but
 * Chromium and fetch reject it before making any request. Keep automatically
 * selected HTTP endpoints in a high range. Respect caller-selected ports.
 * @param {import("node:net").Server} server
 * @param {string} host
 * @param {{port?:number, minimumPort?:number, signal?:AbortSignal}} [options]
 */
export async function listenForBrowser(server, host, { port = 0, minimumPort = 0, signal } = {}) {
  if (!Number.isInteger(minimumPort) || minimumPort < 0 || minimumPort > 65535) throw new RangeError("Invalid minimum port");
  if (port !== 0 && port < minimumPort) throw new RangeError(`Application port must be ${minimumPort}–65535`);
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const selected = port || randomInt(Math.max(20000, minimumPort), 65536);
      server.listen({ host, port: selected, exclusive: true });
      await once(server, "listening");
      if (signal?.aborted) {
        server.close();
        signal.throwIfAborted();
      }
      return;
    } catch (error) {
      if (port || attempt >= 63 || !["EADDRINUSE", "EACCES"].includes(error.code)) throw error;
    }
  }
}
