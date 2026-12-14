import assert from "node:assert/strict";
import { listenForBrowser } from "../http/browser-listener.mjs";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";
import sharp from "sharp";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildHtmlExportFileName } = await jiti.import("./html-preview.ts");
const { HTML_EXPORT_MAX_BYTES, HTML_EXPORT_MAX_REQUEST_BYTES, parseSvgWarningsHeader } = await jiti.import("./html-svg-export.ts");
const { fetchPublicHtmlAsset, isHtmlExportUrlAllowed } = await jiti.import("./html-export-network.ts");
const { closeHtmlExportBrowser, exportHtmlPreview, HtmlExportBusyError } = await jiti.import("@/lib/file-preview/html-export-server");
const { POST } = await jiti.import("../../app/api/html-preview/export/route.ts");
const { validateClipboardPng } = await jiti.import("../../desktop/src/clipboard-png.ts");

test.after(async () => {
  await closeHtmlExportBrowser();
});

function readPngDimensions(buffer) {
  validateClipboardPng(buffer);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

test("classifies public, inline and blocked export URLs before DNS resolution", () => {
  for (const allowed of [
    "about:blank", "data:image/png;base64,AAAA", "blob:null/1234", "https://cdn.example.com/chart.js", "https://[2606:4700::1]/",
  ]) {
    assert.equal(isHtmlExportUrlAllowed(allowed), true, allowed);
  }
  for (const blocked of [
    "file:///fixture.txt", "http://localhost/image.png", "http://sub.localhost./", "http://127.0.0.1/",
    "http://10.0.0.5/", "http://172.16.0.2/", "http://192.168.1.10/", "http://169.254.1.1/", "http://100.64.0.1/",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fc00::1]/", "http://[fe80::1]/", "http://[ff02::1]/",
    "http://[64:ff9b::1]/", "http://[2002::1]/", "http://printer.local/", "http://host.home.arpa./",
    "http://printer/", "http://asset.internal/", "http://2130706433/", "ws://example.com/socket",
  ]) {
    assert.equal(isHtmlExportUrlAllowed(blocked), false, blocked);
  }
  assert.deepEqual(parseSvgWarningsHeader("foreign-object, js-animation-omitted, unknown-token"), ["foreign-object", "js-animation-omitted"]);
  assert.equal(buildHtmlExportFileName("季度看板.html", "png"), "季度看板.png");
  assert.equal(buildHtmlExportFileName("CON", "svg"), "preview-CON.svg");
  assert.ok(Buffer.byteLength(buildHtmlExportFileName("🙂".repeat(100), "svg")) < 255);
});

test("asset fetch pins public DNS answers, checks every redirect and serves Chromium stylesheets", { timeout: 30_000 }, async (t) => {
  const lookups = [];
  const connections = [];
  t.mock.method(dns, "lookup", async (hostname) => {
    lookups.push(hostname);
    if (hostname.endsWith(".invalid.")) return [];
    if (hostname === "private.fixture.example.") return [{ address: "192.168.1.1", family: 4 }];
    return [{ address: "8.8.8.8", family: 4 }];
  });
  t.mock.method(http, "request", (url, options, receive) => {
    assert.equal(options.agent, false);
    assert.deepEqual(options.headers, { "accept-encoding": "identity", origin: "null" });
    options.lookup(url.hostname, { family: 4 }, (error, address, family) => {
      assert.ifError(error);
      connections.push([url.hostname, address, family]);
    });
    const redirected = url.pathname !== "/asset.css";
    const response = Readable.from([Buffer.from("body{background:navy}")]);
    response.statusCode = redirected ? 302 : 200;
    response.headers = redirected ? {
      location: url.pathname === "/next" ? "http://public.fixture.example/asset.css" : "http://private.fixture.example/asset.css",
    } : { "content-type": "text/css", "set-cookie": "fixture=session" };
    const outgoing = new EventEmitter();
    outgoing.end = () => receive(response);
    return outgoing;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await fetchPublicHtmlAsset("http://first.fixture.example/next", signal), {
    status: 200, headers: { "content-type": "text/css" }, body: Buffer.from("body{background:navy}"),
  });
  await assert.rejects(fetchPublicHtmlAsset("http://first.fixture.example/unavailable", signal), /requires a public address/);
  assert.deepEqual(lookups, ["first.fixture.example.", "public.fixture.example.", "first.fixture.example.", "private.fixture.example."]);
  assert.deepEqual(connections, [
    ["first.fixture.example", "8.8.8.8", 4],
    ["public.fixture.example", "8.8.8.8", 4],
    ["first.fixture.example", "8.8.8.8", 4],
  ]);
  const png = await exportHtmlPreview({
    html: '<!doctype html><link rel="stylesheet" href="http://first.fixture.example/next"><p>Styled fixture</p>',
    format: "png", width: 390, scale: 1,
  });
  const pixel = await sharp(png.buffer).extract({ left: 385, top: 30, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixel], [0, 0, 128], "Chromium rendered the stylesheet returned after a vetted public redirect");
});

function exportRequest(body, headers = {}) {
  return POST(new Request("http://localhost:30141/api/html-preview/export", {
    method: "POST",
    headers: { host: "localhost:30141", "content-type": "application/json", ...headers },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  }));
}

test("export route enforces trusted origin, JSON content type, streamed and decoded byte limits", { timeout: 30_000 }, async () => {
  const valid = JSON.stringify({ html: "<p>Fixture</p>", format: "svg", width: 390 });
  assert.equal((await exportRequest(valid, { origin: "https://other.example" })).status, 403);
  assert.equal((await exportRequest(valid, { host: "other.example" })).status, 403);
  assert.equal((await exportRequest(valid, { "content-type": "text/plain" })).status, 415);
  assert.equal((await exportRequest("{")).status, 400);
  assert.equal((await exportRequest(JSON.stringify({ html: "", format: "svg" }))).status, 400);
  assert.equal((await exportRequest(JSON.stringify({ html: "<p>Fixture</p>", format: "pdf" }))).status, 400);
  assert.equal((await exportRequest(valid, { "content-length": String(HTML_EXPORT_MAX_REQUEST_BYTES + 1) })).status, 413);
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(HTML_EXPORT_MAX_REQUEST_BYTES + 1)); },
    cancel() { canceled = true; },
  });
  assert.equal((await exportRequest(stream)).status, 413);
  assert.equal(canceled, true);
  const overflow = JSON.stringify({ html: "你".repeat(Math.floor(HTML_EXPORT_MAX_BYTES / 3) + 1), format: "svg" });
  assert.equal((await exportRequest(overflow)).status, 413);

  // The decoded source is exactly 1 MiB despite escaping beyond the JSON envelope's old limit.
  const limit = JSON.stringify({ html: "<!--" + '"'.repeat(HTML_EXPORT_MAX_BYTES - 7) + "-->", format: "svg", width: 390 });
  const svg = await exportRequest(limit, { origin: "http://localhost:30141" });
  assert.equal(svg.status, 200);
  assert.equal(svg.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.equal(svg.headers.get("content-disposition"), 'attachment; filename="preview.svg"');
  assert.equal(svg.headers.get("cache-control"), "no-store");
  assert.equal(svg.headers.get("x-content-type-options"), "nosniff");
  assert.equal(svg.headers.get("x-piora-svg-kind"), "foreign-object");
  assert.equal(svg.headers.get("x-piora-svg-warnings"), "foreign-object");
  assert.equal(svg.headers.get("x-piora-export-width"), "390");
  assert.match(await svg.text(), /<foreignObject /);
});

test("isolated Chromium captures actual page pixels, blocks loopback assets and bounds 1x and 2x dimensions", { timeout: 45_000 }, async (t) => {
  let localHits = 0;
  const server = http.createServer((_req, res) => {
    localHits++;
    res.end("fixture");
  });
  await listenForBrowser(server, "127.0.0.1");
  t.after(() => { server.close(); });
  const port = server.address().port;
  const png = await exportHtmlPreview({
    html: '<!doctype html><style>body{margin:0}.block{height:1500px;background:#123456}</style>'
      + '<div class="block"><img src="http://127.0.0.1:' + port + '/fixture.png"></div>',
    format: "png", width: 390, scale: 2,
  });
  assert.equal(png.format, "png");
  assert.deepEqual(readPngDimensions(png.buffer), { width: 780, height: 3000 });
  assert.deepEqual({ width: png.width, height: png.height }, { width: 780, height: 3000 });
  const pixels = await sharp(png.buffer).extract({ left: 10, top: 2850, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixels], [0x12, 0x34, 0x56], "the image includes content below the initial viewport");
  assert.equal(localHits, 0);

  const responsive = await exportHtmlPreview({
    html: "<!doctype html><style>body{margin:0;height:8500px}@media(min-resolution:2dppx){body{height:14000px}}</style><div>Fixture</div>",
    format: "png", width: 390,
  });
  assert.deepEqual(readPngDimensions(responsive.buffer), { width: 390, height: 8500 });
  const wide = await exportHtmlPreview({
    html: '<!doctype html><style>body{margin:0}</style><div style="height:3500px">Wide fixture</div>',
    format: "png", width: 1600,
  });
  assert.deepEqual(readPngDimensions(wide.buffer), { width: 1600, height: 3500 });
  const capped = await exportHtmlPreview({
    html: '<!doctype html><div style="height:14500px;width:5000px;background:#abc">Oversize fixture</div>',
    format: "png", width: 390,
  });
  assert.deepEqual(readPngDimensions(capped.buffer), { width: 390, height: 12_000 });
});

test("enforces two Chromium export slots and releases a canceled slot", { timeout: 30_000 }, async () => {
  const first = new AbortController();
  const second = new AbortController();
  const exports = [first, second].map(({ signal }) => exportHtmlPreview({ html: "<p>Fixture</p>", format: "png", signal }));
  const outcomes = Promise.allSettled(exports);
  await assert.rejects(exportHtmlPreview({ html: "<p>Fixture</p>", format: "png" }), HtmlExportBusyError);
  assert.equal((await exportRequest(JSON.stringify({ html: "<p>Fixture</p>", format: "png" }))).status, 429);
  first.abort();
  second.abort();
  for (const result of await outcomes) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.name, "AbortError");
  }
  const result = await exportRequest(JSON.stringify({ html: "<p>Fixture</p>", format: "png", width: 390, scale: 1 }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-type"), "image/png");
  assert.deepEqual(readPngDimensions(Buffer.from(await result.arrayBuffer())), { width: 390, height: 800 });
});

test("standalone SVG opens as valid XML with active styles, native SMIL, and bounded canvas snapshots", { timeout: 45_000 }, async () => {
  const native = await exportHtmlPreview({
    html: '<!doctype html><style>body{--dot:#38bdf8;background:#0f172a}.dot{fill:var(--dot);animation:pulse 3s infinite}'
      + '@keyframes pulse{from{opacity:.2}to{opacity:1}}</style>'
      + '<svg viewBox="0 0 320 180" width="320" height="180"><circle class="dot" cx="150" cy="90" r="36">'
      + '<animate attributeName="r" values="36;48;36" dur="2s" repeatCount="indefinite"/></circle></svg>',
    format: "svg", width: 640,
  });
  assert.equal(native.kind, "native-svg");
  assert.deepEqual(native.warnings, []);
  assert.doesNotMatch(native.svg, /<foreignObject\b/);
  assert.match(native.svg, /@keyframes pulse/);
  assert.match(native.svg, /<animate\b/);

  const dashboard = await exportRequest(JSON.stringify({
    html: '<!doctype html><html class="theme"><head><style>:root{--bar:#2563eb}html.theme body{background:#e2e8f0}'
      + '.bar{height:24px;background:var(--bar);animation:grow 5s both}'
      + '@keyframes grow{from{opacity:.2}to{opacity:1}}body::after{content:"]]>"}</style></head><body>'
      + '<h1 onclick="void 0">Animated Dashboard</h1><div class="bar"></div><a href="javascript:void(0)">Fixture</a>'
      + '<iframe></iframe><object></object><embed><canvas width="120" height="60"></canvas>'
      + '<canvas width="6000" height="1000"></canvas><script>'
      + 'const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle="#10b981";ctx.fillRect(0,0,120,60);'
      + '</script></body></html>',
    format: "svg", width: 800,
  }));
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.headers.get("x-piora-svg-kind"), "foreign-object");
  assert.deepEqual(new Set(parseSvgWarningsHeader(dashboard.headers.get("x-piora-svg-warnings"))),
    new Set(["foreign-object", "js-animation-omitted", "canvas-rasterized", "canvas-omitted"]));
  const html = { svg: await dashboard.text() };
  assert.match(html.svg, /<foreignObject\b/);
  assert.match(html.svg, /\]\]\]\]><!\[CDATA\[>/);
  assert.match(html.svg, /data:image\/png;base64,/);
  assert.doesNotMatch(html.svg, /<(?:script|iframe|object|embed)\b|\sonclick=|javascript:/i);

  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    await page.route("https://svg-fixture.invalid/**", (route) => route.fulfill({
      contentType: "image/svg+xml",
      body: route.request().url().endsWith("/native.svg") ? native.svg : html.svg,
    }));
    await page.goto("https://svg-fixture.invalid/native.svg");
    const dot = page.locator("circle.dot");
    assert.deepEqual(await dot.evaluate((element) => {
      const root = document.documentElement;
      root.pauseAnimations();
      root.setCurrentTime(1);
      return { fill: getComputedStyle(element).fill, animation: getComputedStyle(element).animationName, radius: element.r.animVal.value };
    }), { fill: "rgb(56, 189, 248)", animation: "pulse", radius: 48 });

    await page.goto("https://svg-fixture.invalid/dashboard.svg");
    assert.equal(await page.locator("parsererror").count(), 0);
    const layout = await page.locator("foreignObject .bar").evaluate((element) => ({
      bg: getComputedStyle(element).backgroundColor,
      bodyBg: getComputedStyle(element.parentElement).backgroundColor,
      animation: getComputedStyle(element).animationName,
      after: getComputedStyle(element.parentElement, "::after").content,
      namespace: element.namespaceURI,
    }));
    assert.deepEqual(layout, {
      bg: "rgb(37, 99, 235)", bodyBg: "rgb(226, 232, 240)", animation: "grow", after: '"]]>"',
      namespace: "http://www.w3.org/1999/xhtml",
    });
    assert.equal(await page.locator("foreignObject img").evaluate((img) => img.naturalWidth), 120);
  } finally {
    await browser.close();
  }
});
