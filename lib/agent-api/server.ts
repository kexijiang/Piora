import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { BridgeHost, BridgeSession } from "./host";
import { BridgeError, fields, parseMessage, pending, publicEvent, responseFor, type JsonBody } from "./protocol";

const MAX_BODY = 16 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<JsonBody> {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new BridgeError(415, "expected_json");
  if (Number(req.headers["content-length"]) > MAX_BODY) throw new BridgeError(413, "body_too_large");
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_BODY) throw new BridgeError(413, "body_too_large");
    chunks.push(chunk);
  }
  const value = (() => { try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return null; } })();
  if (!value || Array.isArray(value) || typeof value !== "object") throw new BridgeError(400, "invalid_body");
  return value;
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function events(res: ServerResponse, session: BridgeSession, id: string) {
  if (res.destroyed) return;
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  const disposers: Array<() => void> = [];
  const heartbeat = setInterval(() => write(": keep-alive\n\n"), 15_000);
  function close() {
    clearInterval(heartbeat);
    for (const dispose of disposers.splice(0)) dispose();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
  function write(chunk: string) {
    if (!session.isAlive() || session.sessionId !== id || res.destroyed || res.writableEnded) return close();
    // Bound memory when the remote client stops consuming the stream.
    if (res.writableLength > 1024 * 1024) return res.destroy();
    res.write(chunk);
  }
  res.once("close", close);
  res.once("error", close);
  disposers.push(session.onDestroy(close));
  disposers.push(session.onEvent(event => {
    const projected = publicEvent(event);
    if (projected) write("data: " + JSON.stringify(projected) + "\n\n");
  }));
  if (res.destroyed || res.writableEnded) return close();
  write('data: {"type":"ready"}\n\n');
}

export function createAgentServer(host: BridgeHost, tokenSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(tokenSha256)) throw new Error("Invalid Agent API configuration");
  const expected = Buffer.from(tokenSha256, "hex");
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
      req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw new BridgeError(403, "local_clients_only");
    const secret = /^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!secret || !timingSafeEqual(expected, createHash("sha256").update(secret).digest())) throw new BridgeError(401, "unauthorized");
    const post = req.method === "POST";
    if (!post && req.method !== "GET") throw new BridgeError(405, "method_not_allowed");
    const path = req.url ?? "";
    if (!post && path === "/v1") return json(res, { version: 1, capabilities: ["sessions", "messages", "images", "events", "approvals", "questions"] });
    if (path === "/v1/sessions") {
      if (!post) return json(res, { sessions: await host.list() });
      const body = await readBody(req);
      fields(body, ["name"]);
      if (body.name !== undefined && (typeof body.name !== "string" || body.name.length > 200)) throw new BridgeError(400, "invalid_name");
      return json(res, { id: await host.create(body.name as string | undefined) }, 201);
    }
    const match = /^\/v1\/sessions\/([a-zA-Z0-9_-]{1,128})(?:\/(messages|events|answers))?$/.exec(path);
    if (!match || post !== (match[2] === "messages" || match[2] === "answers")) throw new BridgeError(404, "not_found");
    const [, id, action] = match;
    const body = post ? await readBody(req) : {};
    const message = action === "messages" ? parseMessage(body) : undefined;
    const session = await host.select(id);
    if (!session.isAlive() || session.sessionId !== id) throw new BridgeError(409, "session_changed");
    if (action === "events") return events(res, session, id);
    if (message) {
      const { commandId, status } = await host.dispatch(session, message);
      return json(res, { id, commandId, status }, 202);
    }
    const requests = session.getPendingUiRequests();
    if (action === "answers") {
      // The GUI and all bridge clients use the very same synchronous resolver.
      // Only its return value, not a preflight lookup, determines the winner.
      const result = await session.send(responseFor(body, requests)) as { status: string };
      if (result.status !== "answered") throw new BridgeError(409, "no_longer_pending");
      return json(res, { status: "answered" });
    }
    return json(res, { id, pending: requests.map(pending).filter(Boolean) });
  }
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    void handle(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      const failure = error instanceof BridgeError ? error : new BridgeError(500, "host_error");
      res.setHeader("Connection", "close");
      json(res, { error: failure.code }, failure.status);
    });
  });
  server.maxConnections = 32;
  return server;
}
