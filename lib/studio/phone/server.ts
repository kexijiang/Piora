import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as httpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { androidBridge, openAndroid } from "./usb.ts";
import { createIdentity } from "./certificate.ts";
import { listenForBrowser } from "../../http/browser-listener.mjs";
import { array, id, integer, object, option, requireThat, StudioError } from "../validation.ts";
import { bindPhone, checkGrant, phoneCommand, type Wake } from "./access.ts";
import type { PhoneOptions, PhoneState } from "./types.ts";

const PAIR_MS = 5 * 60_000;
const ACTIVE_MS = 8 * 3_600_000;
const LOOPBACK = "127.0.0.1";
const secret = () => randomBytes(32).toString("base64url");
const digits = (length: number) => String(randomInt(0, 10 ** length)).padStart(length, "0");
function equal(actual: unknown, expected?: string) {
  if (typeof actual !== "string" || !expected || actual.length > 80 || Buffer.byteLength(actual) !== Buffer.byteLength(expected)) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
function hosts() {
  const privateAddress = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
  return [LOOPBACK, ...new Set(Object.values(networkInterfaces()).flatMap(nics => (nics ?? [])
    .filter(n => !n.internal && n.family === "IPv4" && privateAddress.test(n.address)).map(n => n.address)))];
}
export function idlePhone(): PhoneState {
  return { state: "off", hosts: hosts(), usb: !!androidBridge() };
}
export function parseGrant(raw: unknown): PhoneOptions {
  const data = object(raw);
  const agenda = data.agenda === undefined ? undefined : option(data.agenda,["view","complete"] as const);
  requireThat(!agenda || !(data.control || data.launch || data.tools), "Choose either tasks or agenda",403);
  const apps = array(data.apps, 8, v => {
    const app = object(v);
    return { id: id(app.id), revision: integer(app.revision), ...(agenda && {agendaRevision:integer(app.agendaRevision)}) };
  });
  requireThat(apps.length && new Set(apps.map(app => app.id)).size === apps.length, "Select one to eight applications");
  return {
    host: option(data.host, hosts()), apps, ...(agenda && {agenda}), control: data.control === true, launch: data.launch === true,
    language: option(data.language, ["zh-CN", "en"] as const), tools: data.tools === true,
  };
}
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/phone.js", ["phone.js", "text/javascript"]],
  ["/phone.css", ["phone.css", "text/css"]],
]);
async function readBody(req: IncomingMessage) {
  requireThat(req.headers["content-type"] === "application/json", "JSON only", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    requireThat(size <= 64_000, "Too large", 413);
    chunks.push(part);
  }
  return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

/** Ephemeral, isolated origin. Its fixed surface deliberately cannot proxy arbitrary Piora requests. */
export class PhoneLink {
  private readonly server;
  private readonly files = new Map<string, { type: string; data: Buffer }>();
  private readonly grant: PhoneOptions;
  private readonly runner: Wake;
  private readonly fingerprint?: string;
  private port = 0;
  private origin = "";
  private pin = digits(8);
  private failures = 0;
  private claim?: string;
  private challenge?: string;
  private token?: string;
  private expires = Date.now() + PAIR_MS;
  private timeout?: NodeJS.Timeout;
  private removeForward?: () => Promise<void>;
  private opening?: Promise<void>;
  private closing?: Promise<void>;
  private minute = 0;
  private launches = 0;
  private requests = 0;
  private stopped = false;
  private readonly starting = new AbortController();
  constructor(options: PhoneOptions, runner: Wake) {
    this.grant = bindPhone(parseGrant(options));
    this.runner = runner;
    const handle = (req: IncomingMessage, res: ServerResponse) => {
      void this.handle(req, res).catch(error => {
        if (res.writableEnded) return;
        const code = error instanceof StudioError ? error.status : 400;
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof StudioError ? error.message : "Request failed" }));
      });
    };
    if (this.grant.host === LOOPBACK) this.server = httpServer(handle);
    else {
      const tls = createIdentity(this.grant.host);
      this.fingerprint = tls.fingerprint;
      this.server = httpsServer({ cert: tls.cert, key: tls.key, minVersion: "TLSv1.2" }, handle);
    }
    this.server.maxConnections = 12;
    this.server.requestTimeout = 10_000;
    this.server.headersTimeout = 8000;
    this.server.setTimeout(15_000, socket => socket.destroy());
  }

  async start() {
    requireThat(!this.stopped && !this.port, "Link unavailable");
    checkGrant(this.grant);
    for (const [url, [name, type]] of assets) {
      const data = readFileSync(join(process.cwd(), "public", "studio-phone", name));
      this.files.set(url, { type, data });
    }
    await listenForBrowser(this.server,this.grant.host,{signal:this.starting.signal});
    const addr = this.server.address();
    requireThat(!this.stopped && addr && typeof addr !== "string", "Could not open phone link");
    this.port = addr.port;
    this.origin = (this.fingerprint ? "https://" : "http://") + this.grant.host + ":" + this.port;
    this.server.on("error", () => { void this.close(); });
    this.server.unref();
    this.arm(PAIR_MS);
    return this.status();
  }
  async openUSB(selection?: unknown) {
    requireThat(!this.opening && !this.removeForward && this.valid() && !this.claim && !this.token && this.grant.host === LOOPBACK && this.port, "Start a local link first", 409);
    this.opening = openAndroid(this.port,selection).then(async remove => {
      if (this.stopped) await remove();
      else this.removeForward = remove;
    });
    try {
      await this.opening;
    } finally { this.opening = undefined; }
  }
  private arm(ttl: number) {
    clearTimeout(this.timeout);
    this.expires = Date.now() + ttl;
    this.timeout = setTimeout(() => void this.close(), ttl);
    this.timeout.unref?.();
  }
  approve(challenge: unknown) {
    requireThat(this.valid() && !this.token && this.claim && equal(challenge, this.challenge), "Check the matching code", 409);
    this.token = secret();
    this.challenge = undefined;
    this.arm(ACTIVE_MS);
    return this.status();
  }
  private valid() {
    if (this.stopped) return false;
    if (this.expires > Date.now()) {
      try { checkGrant(this.grant); return true; }
      catch { /* A version, archive, or profile change revokes the whole link. */ }
    }
    void this.close();
    return false;
  }
  includes(id: string) { return this.grant.apps.some(app => app.id === id); }
  status(): PhoneState {
    if (!this.valid()) return idlePhone();
    const state = this.token ? "active" : this.claim ? "pending" : "pairing";
    return {
      ...idlePhone(), state, url: this.origin + "/", expires: this.expires, fingerprint: this.fingerprint,
      forwarded: !!this.removeForward,
      code: state === "pairing" ? this.pin : undefined, challenge: this.challenge,
      agenda: this.grant.agenda, control: this.grant.control, launch: this.grant.launch, tools: this.grant.tools, apps: this.grant.apps,
    };
  }
  close() {
    return this.closing ??= this.disconnect();
  }
  private async disconnect() {
    this.stopped = true;
    this.starting.abort();
    this.pin = "";
    this.claim = this.token = this.challenge = undefined;
    clearTimeout(this.timeout);
    if (this.server.listening) this.server.close();
    this.server.closeAllConnections();
    const remove = this.removeForward;
    this.removeForward = undefined;
    await this.opening?.catch(() => {});
    if (remove) await remove().catch(() => console.warn("[studio] Could not remove the disconnected device's temporary port"));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    requireThat(!this.stopped && this.expires > Date.now() && req.headers.host === this.grant.host + ":" + this.port, "Link expired", 403);
    const asset = this.files.get(req.url || "");
    if (req.method === "GET" && asset) {
      res.setHeader("Content-Type", asset.type + "; charset=utf-8");
      res.setHeader("Content-Language", this.grant.language);
      res.end(asset.type === "text/html" ? asset.data.toString("utf8").replace('lang="zh-CN"', 'lang="' + this.grant.language + '"') : asset.data);
      return;
    }
    requireThat(req.method === "POST" && req.url === "/link", "Not found", 404);
    requireThat(req.headers.origin === this.origin && (!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin"), "Invalid origin", 403);
    const data = await readBody(req);
    requireThat(!this.stopped && this.expires > Date.now(), "Disconnected", 403);
    const send = (body: unknown) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(body));
    };
    if (data.action === "pair") {
      requireThat(!this.token && !this.claim && this.failures < 5, "A phone is already linked or awaiting approval", 409);
      if (!equal(data.code, this.pin)) {
        if (++this.failures >= 5) setImmediate(() => void this.close());
        throw new StudioError("Incorrect code", 401);
      }
      requireThat(this.valid(), "Disconnected", 403);
      this.pin = "";
      this.claim = secret();
      this.challenge = digits(6);
      return send({ claim: this.claim, challenge: this.challenge });
    }
    if (data.action === "claim") {
      requireThat(equal(data.claim, this.claim), "Invalid request", 403);
      requireThat(this.valid(), "Disconnected", 403);
      if (!this.token) return send({ pending: true });
      this.claim = undefined;
      return send({ token: this.token });
    }
    requireThat(equal(req.headers.authorization, this.token && "Bearer " + this.token), "Access denied", 403);
    if (data.action === "leave") {
      send({ ok: true });
      setImmediate(() => void this.close());
      return;
    }
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.launches = this.requests = 0; }
    requireThat(++this.requests <= 120 && (!["run","complete","undo"].includes(String(data.action)) || ++this.launches <= 30), "Please wait a minute", 429);
    requireThat(this.valid(), "Disconnected", 403);
    send(phoneCommand(this.grant, data, this.runner));
  }
}
