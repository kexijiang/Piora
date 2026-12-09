import { lookup } from "node:dns/promises";
import { request as requestHttp, type IncomingMessage } from "node:http";
import { request as requestHttps } from "node:https";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

const MAX_REDIRECTS = 4;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const ASSET_TIMEOUT_MS = 4_000;

const reservedIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  reservedIpv4.addSubnet(network, prefix);
}

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const reservedIpv6 = new BlockList();
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  reservedIpv6.addSubnet(network, prefix, "ipv6");
}

function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4: return !reservedIpv4.check(address);
    case 6: return globalIpv6.check(address, "ipv6") && !reservedIpv6.check(address, "ipv6");
    default: return false;
  }
}

function networkHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$|\.$/g, "");
}

export function isHtmlExportUrlAllowed(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "data:" || url.protocol === "blob:" || url.href === "about:blank") return true;
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return false;
    const hostname = networkHostname(url);
    if (isIP(hostname)) return isPublicAddress(hostname);
    return hostname.includes(".") && !/\.(?:localhost|local|internal|home\.arpa)$/i.test(hostname);
  } catch {
    return false;
  }
}

async function connectToPublicAsset(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  const hostname = networkHostname(url);
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await lookup(hostname + ".", { all: true, order: "ipv4first" });
  signal.throwIfAborted();
  const localAddresses = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);
  const local = new BlockList();
  for (const { address, family } of localAddresses) {
    local.addAddress(address, family === "IPv6" ? "ipv6" : "ipv4");
  }
  if (!addresses.length || addresses.some(({ address, family }) => (
    !isPublicAddress(address) || local.check(address, family === 6 ? "ipv6" : "ipv4")
  ))) {
    throw new Error("HTML export requires a public address");
  }
  const target = addresses[0];
  const request = url.protocol === "https:" ? requestHttps : requestHttp;
  return await new Promise((resolve, reject) => {
    // Pin the vetted IP while preserving the original HTTP Host and TLS server name.
    const init = request(url, {
      agent: false,
      family: target.family,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      signal,
      headers: { "accept-encoding": "identity", origin: "null" },
    }, resolve);
    init.on("error", reject);
    init.end();
  });
}

export async function fetchPublicHtmlAsset(rawUrl: string, signal: AbortSignal) {
  const assetSignal = AbortSignal.any([signal, AbortSignal.timeout(ASSET_TIMEOUT_MS)]);
  let url = new URL(rawUrl);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    assetSignal.throwIfAborted();
    if (!isHtmlExportUrlAllowed(url.href) || (url.protocol !== "https:" && url.protocol !== "http:")) break;
    const response = await connectToPublicAsset(url, assetSignal);
    const status = response.statusCode ?? 502;
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      response.destroy();
      url = new URL(response.headers.location, url);
      continue;
    }
    // Supply only the headers Chromium needs to render the resource. Avoid
    // forwarding cookies, redirects or compressed bodies to the renderer.
    if (status !== 200 || Number(response.headers["content-length"]) > MAX_ASSET_BYTES
        || (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity")) {
      response.destroy();
      throw new Error("Unsupported HTML export asset response");
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > MAX_ASSET_BYTES) throw new Error("HTML export asset is too large");
      chunks.push(chunk);
    }
    const headers: Record<string, string> = {};
    for (const name of ["content-type", "access-control-allow-origin", "x-content-type-options"]) {
      const value = response.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    return { status, headers, body: Buffer.concat(chunks, bytes) };
  }
  throw new Error("HTML export asset destination is blocked");
}
