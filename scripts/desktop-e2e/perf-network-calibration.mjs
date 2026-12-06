import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright-core";
import { attachPerfNetwork } from "./perf-network.mjs";

const output = resolve(process.argv[2]);
const binary = process.argv[3];
await mkdir(output, { recursive: true });

const sockets = new Set();
const server = createServer((request, response) => {
  if (request.url.startsWith("/api/calibration/events")) {
    sockets.add(response);
    request.once("close", () => sockets.delete(response));
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    response.write("data: initialized\n\n");
    return;
  }
  if (request.url.startsWith("/api/calibration/probe")) {
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ atMs: Date.now(), activeAtServer: sockets.size }));
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end("<!doctype html><title>Loopback socket diagnostic control</title>");
});

await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: binary,
  headless: true,
  args: ["--log-net-log=" + join(output, "netlog.raw.json")],
});
try {
  const page = await browser.newPage();
  await page.goto(origin);
  const network = await attachPerfNetwork(page);
  const controls = { origin, browserVersion: browser.version(), idle: [], saturated: [] };
  for (let index = 0; index < 8; index++) {
    if (!index) network.begin("idle-0-sse");
    const result = await page.evaluate(async () => {
      const start = performance.now();
      const response = await fetch("/api/calibration/probe?case=idle", { cache: "no-store" });
      const result = await response.json();
      return { ...result, browserElapsedMs: performance.now() - start };
    });
    controls.idle.push(result);
  }
  network.end("idle-0-sse");

  for (let index = 0; index < 8; index++) {
    if (!index) network.begin("saturation-6-sse");
    const result = await page.evaluate(async index => {
      const streams = Array.from({ length: 6 }, (_, seq) =>
        new EventSource(`/api/calibration/events?sample=${index}&stream=${seq}`));
      try {
        await Promise.all(streams.map(stream => new Promise((done, fail) => {
          stream.onopen = done;
          stream.onerror = () => fail(new Error("Failed to open calibration stream"));
        })));
        const start = performance.now();
        let releasedAfterMs;
        const timer = setTimeout(() => { releasedAfterMs = performance.now() - start; streams[0].close(); }, 250);
        try {
          const response = await fetch("/api/calibration/probe?case=saturated", { cache: "no-store" });
          const result = await response.json();
          return { ...result, releasedAfterMs, browserElapsedMs: performance.now() - start };
        } finally { clearTimeout(timer); }
      } finally { for (const stream of streams) stream.close(); }
    }, index);
    controls.saturated.push(result);
  }
  network.end("saturation-6-sse");
  await network.save(join(output, "cdp-network.json"));
  await network.close();
  await writeFile(join(output, "probe-raw.json"), JSON.stringify(controls, null, 2));
  process.stdout.write(JSON.stringify({ origin, browserVersion: controls.browserVersion, output }) + "\n");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
