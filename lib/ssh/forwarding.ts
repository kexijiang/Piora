import { randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import type { SSHSession } from "./session-manager";

export interface SSHForward {
  id: string;
  localPort: number;
  host: string;
  remotePort: number;
  active: number;
  error?: string;
}

function port(value: unknown, minimum: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > 65535) throw new TypeError("Invalid port");
  return value;
}

/** Local, explicitly started TCP forwards only. No wildcard bind or automatic restart. */
export function createSSHForward(session: SSHSession, input: Record<string, unknown>) {
  const host = input.host;
  if (typeof host !== "string" || !host || host.length > 253 || /[\s\0/]/.test(host)) throw new TypeError("Invalid destination host");
  const state: SSHForward = {
    id: randomUUID(), localPort: port(input.localPort, 0), host, remotePort: port(input.remotePort, 1), active: 0,
  };
  const sockets = new Set<Socket>();
  let closed = false;
  const server = createServer(socket => {
    if (closed || sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    const deadline = setTimeout(() => { state.error = "Remote connection timed out"; socket.destroy(); }, 20_000);
    socket.once("close", () => { clearTimeout(deadline); sockets.delete(socket); });
    void session.forwardOut(host, state.remotePort).then(channel => {
      clearTimeout(deadline);
      channel.on("error", (error: Error) => { state.error = error.message; socket.destroy(); });
      if (closed || socket.destroyed) { channel.close(); return; }
      delete state.error;
      socket.once("close", () => channel.close());
      channel.once("close", () => socket.destroy());
      socket.pipe(channel).pipe(socket);
    }, error => {
      state.error = error instanceof Error ? error.message : String(error);
      socket.destroy();
    });
  });
  server.on("error", error => { state.error = error.message; });
  return {
    id: state.id,
    snapshot: (): SSHForward => ({ ...state, active: sockets.size }),
    listen: () => new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: state.localPort, exclusive: true }, () => {
        server.removeListener("error", reject);
        const address = server.address();
        if (closed || !address || typeof address === "string") {
          server.close();
          reject(new Error("SSH forwarding cancelled"));
          return;
        }
        state.localPort = address.port;
        resolve();
      });
    }),
    close: () => {
      closed = true;
      if (server.listening) server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
