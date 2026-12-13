import { randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:net";

export const LOOPBACK_HOST = "127.0.0.1";
const LOW = 20_000;
const HIGH = 65_535;

/** Keep the desktop package independent of the Next application. As for
 * lib/http/browser-listener.mjs, the OS-assigned port may be unusable for
 * Chromium and fetch. An explicitly configured port must never drift. */
export async function listenLoopback(server: Server, preferred?: number): Promise<number> {
  if (preferred !== undefined && (!Number.isInteger(preferred) || preferred < LOW || preferred > HIGH)) {
    throw new Error("Piora requires a local port in 20000–65535, outside the DevEco service range");
  }
  for (let attempt = 0; attempt < 128; attempt++) {
    const port = preferred ?? randomInt(LOW, HIGH + 1);
    try {
      server.listen({ host: LOOPBACK_HOST, port, exclusive: true });
      await once(server, "listening");
      return port;
    } catch (cause) {
      const { code } = cause as NodeJS.ErrnoException;
      if (preferred !== undefined || (code !== "EADDRINUSE" && code !== "EACCES")) throw cause;
    }
  }
  throw new Error("No available loopback port in 20000–65535");
}

/** For child processes that accept only a port number. In-process services
 * should bind their actual listener with listenLoopback to keep ownership. */
export async function reservePort(preferred?: number) {
  const probe = createServer();
  probe.unref();
  const port = await listenLoopback(probe, preferred);
  await new Promise<void>((resolve,reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}
