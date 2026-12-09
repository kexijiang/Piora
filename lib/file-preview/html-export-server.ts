import { existsSync } from "node:fs";
import { chromium, type Browser, type CDPSession } from "playwright-core";
import { APP_DISPLAY_NAME } from "@/lib/branding";
import { fetchPublicHtmlAsset } from "./html-export-network";
import {
  clampHtmlExportScale,
  clampHtmlExportWidth,
  HTML_EXPORT_MAX_HEIGHT,
  HTML_EXPORT_RETINA_HEIGHT_LIMIT,
  type HtmlExportFormat,
  type LiveSvgSnapshot,
} from "./html-svg-export";
import { extractLiveSvgSnapshot } from "./html-svg-snapshot";

// An HTTP fixture origin lets Chromium use both HTTP and HTTPS assets through the broker.
const DOCUMENT_URL = "http://piora-html-export.invalid/";
const IDLE_BROWSER_CLOSE_MS = 60_000;
const MAX_CONCURRENT_EXPORTS = 2;
const MAX_ASSET_REQUESTS = 80;
const MAX_IN_FLIGHT_ASSETS = 8;
const MAX_TOTAL_ASSET_BYTES = 24 * 1024 * 1024;
// Bound bitmap memory for both rendering and the downstream clipboard write.
const MAX_PNG_PIXELS = 20_000_000;
const EXPORT_TIMEOUT_MS = 20_000;
const PAGE_CONTENT_TIMEOUT_MS = 8_000;
const PAGE_LOAD_SETTLE_MS = 1_500;

const CONTENT_SECURITY_POLICY = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https: http: data: blob:",
  "style-src 'unsafe-inline' https: http: data: blob:",
  "img-src https: http: data: blob:",
  "font-src https: http: data: blob:",
  "media-src https: http: data: blob:",
  "connect-src https: http:",
].join("; ");

export class HtmlExportBusyError extends Error {}
export class HtmlExportTimeoutError extends Error {}

export type HtmlExportResult =
  | { format: "png"; buffer: Buffer; width: number; height: number; contentType: "image/png" }
  | (LiveSvgSnapshot & { format: "svg"; contentType: "image/svg+xml; charset=utf-8" });

let sharedBrowser: Promise<Browser> | null = null;
let closingBrowser: Promise<void> | null = null;
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
let activeExports = 0;

function cancelIdleClose() {
  if (idleCloseTimer) clearTimeout(idleCloseTimer);
  idleCloseTimer = null;
}

export async function closeHtmlExportBrowser(): Promise<void> {
  cancelIdleClose();
  const pending = sharedBrowser;
  sharedBrowser = null;
  if (pending) {
    const close = pending.then((browser) => browser.close()).catch(() => {});
    closingBrowser = close;
    await close;
    if (closingBrowser === close) closingBrowser = null;
  } else {
    await closingBrowser;
  }
}

async function launchIsolatedChromium(): Promise<Browser> {
  const configuredExecutable = process.env.PIORA_BROWSER_EXECUTABLE?.trim();
  const installedChannels = process.platform === "win32" ? ["msedge", "chrome"] : ["chrome", "msedge"];
  const bundledExecutable = chromium.executablePath();
  const candidates = [
    ...(configuredExecutable ? [{ executablePath: configuredExecutable }] : []),
    ...installedChannels.map((channel) => ({ channel })),
    ...(existsSync(bundledExecutable) ? [{ channel: "chromium" }] : []),
  ];
  for (const candidate of candidates) {
    try {
      // Playwright owns process cleanup on exit and OS signals. Chromium has no
      // usable network path of its own; approved assets are fulfilled by Node.
      return await chromium.launch({
        ...candidate,
        headless: true,
        chromiumSandbox: true,
        timeout: 5_000,
        proxy: { server: "http://piora-html-export-proxy.invalid:9", bypass: "<-loopback>" },
        args: ["--host-resolver-rules=MAP * ~NOTFOUND", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
      });
    } catch {
      // Try the next installed Chromium.
    }
  }
  throw new Error(APP_DISPLAY_NAME + " could not start an isolated Chromium. Install Microsoft Edge or Chrome, or set PIORA_BROWSER_EXECUTABLE.");
}

async function getExportBrowser(): Promise<Browser> {
  await closingBrowser;
  if (!sharedBrowser) {
    const pending = launchIsolatedChromium();
    sharedBrowser = pending;
    const forgetBrowser = () => {
      if (sharedBrowser === pending) sharedBrowser = null;
    };
    void pending.then((browser) => {
      browser.once("disconnected", forgetBrowser);
      if (!browser.isConnected()) forgetBrowser();
    }, forgetBrowser);
  }
  return await sharedBrowser;
}

interface IsolatedPage {
  session: CDPSession;
  evaluate<T, Arg>(fn: (arg: Arg) => T | Promise<T>, arg: Arg): Promise<T>;
}

async function withIsolatedPage<T>(
  browser: Browser,
  html: string,
  width: number,
  scale: number,
  signal: AbortSignal,
  run: (world: IsolatedPage) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const context = await browser.newContext({
    viewport: { width, height: 800 },
    deviceScaleFactor: scale,
    serviceWorkers: "block",
    acceptDownloads: false,
    permissions: [],
  });
  const assetController = new AbortController();
  let closing: Promise<void> | undefined;
  const close = () => {
    assetController.abort();
    closing ??= context.close().catch(() => {});
    return closing;
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    let servedDocument = false;
    let assetRequests = 0;
    let inFlightAssets = 0;
    let assetBytes = 0;
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        if (!servedDocument && request.isNavigationRequest() && request.url() === DOCUMENT_URL) {
          servedDocument = true;
          await route.fulfill({ body: html, headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": CONTENT_SECURITY_POLICY,
            "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=()",
          } });
          return;
        }
        if (request.isNavigationRequest() || request.method() !== "GET" || assetBytes >= MAX_TOTAL_ASSET_BYTES
            || inFlightAssets >= MAX_IN_FLIGHT_ASSETS || assetRequests >= MAX_ASSET_REQUESTS) {
          await route.abort("blockedbyclient");
          return;
        }
        assetRequests++;
        inFlightAssets++;
        try {
          const asset = await fetchPublicHtmlAsset(request.url(), assetController.signal);
          assetBytes += asset.body.length;
          if (assetBytes <= MAX_TOTAL_ASSET_BYTES) await route.fulfill(asset);
          else await route.abort("blockedbyclient");
        } finally {
          inFlightAssets--;
        }
      } catch {
        await route.abort("blockedbyclient").catch(() => {});
      }
    });

    const page = await context.newPage();
    page.on("dialog", (dialog) => { void dialog.dismiss().catch(() => {}); });
    await page.goto(DOCUMENT_URL, { waitUntil: "domcontentloaded", timeout: PAGE_CONTENT_TIMEOUT_MS });
    await page.waitForLoadState("load", { timeout: PAGE_LOAD_SETTLE_MS }).catch(() => {});
    const session = await context.newCDPSession(page);
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "piora-html-export" });
    const evaluate: IsolatedPage["evaluate"] = async (fn, arg) => {
      const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
        expression: "(" + fn.toString() + ")(" + JSON.stringify(arg) + ")",
        contextId: executionContextId,
        returnByValue: true,
        awaitPromise: true,
      });
      if (exceptionDetails) throw new Error("Unable to capture the rendered HTML document");
      return result.value;
    };
    await evaluate(async (fontTimeout) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let firstFrame = 0;
      let secondFrame = 0;
      try {
        await Promise.race([document.fonts.ready, new Promise((resolve) => { timer = setTimeout(resolve, fontTimeout); })]);
      } finally {
        clearTimeout(timer);
      }
      try {
        const painted = new Promise<void>((resolve) => {
          firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(() => resolve()); });
        });
        await Promise.race([painted, new Promise((resolve) => { timer = setTimeout(resolve, 200); })]);
      } finally {
        clearTimeout(timer);
        cancelAnimationFrame(firstFrame);
        cancelAnimationFrame(secondFrame);
      }
    }, 800);
    return await run({ session, evaluate });
  } finally {
    signal.removeEventListener("abort", close);
    await close();
  }
}

async function capturePng(world: IsolatedPage, width: number, scale: number) {
  const height = await world.evaluate((maxHeight) => {
    const root = document.documentElement;
    const body = document.body;
    if ([root, body].filter((element) => element !== null).every((element) => (
      getComputedStyle(element).backgroundColor === "rgba(0, 0, 0, 0)"
    ))) root.style.setProperty("background-color", "#ffffff", "important");
    return Math.min(maxHeight, Math.max(120, root.scrollHeight, body?.scrollHeight ?? 0));
  }, HTML_EXPORT_MAX_HEIGHT);
  if (scale > 1 && (height > HTML_EXPORT_RETINA_HEIGHT_LIMIT || width * height * scale ** 2 > MAX_PNG_PIXELS)) return null;
  const { data } = await world.session.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale },
  });
  const buffer = Buffer.from(data, "base64");
  return { format: "png", contentType: "image/png", buffer, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) } as const;
}

export async function exportHtmlPreview({
  html, format, width: requestedWidth, scale: requestedScale, signal: requestSignal,
}: {
  html: string;
  format: HtmlExportFormat;
  width?: number;
  scale?: number;
  signal?: AbortSignal;
}): Promise<HtmlExportResult> {
  requestSignal?.throwIfAborted();
  if (activeExports >= MAX_CONCURRENT_EXPORTS) throw new HtmlExportBusyError("HTML export is busy");
  activeExports++;
  cancelIdleClose();
  const deadline = AbortSignal.timeout(EXPORT_TIMEOUT_MS);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  const width = clampHtmlExportWidth(requestedWidth);
  const scale = clampHtmlExportScale(requestedScale);
  try {
    const browser = await getExportBrowser();
    if (format === "svg") {
      const snapshot = await withIsolatedPage(browser, html, width, 1, signal, (world) => (
        world.evaluate(extractLiveSvgSnapshot, { width, maxHeight: HTML_EXPORT_MAX_HEIGHT })
      ));
      return { format, contentType: "image/svg+xml; charset=utf-8", ...snapshot };
    }
    const png = await withIsolatedPage(browser, html, width, scale, signal, (world) => capturePng(world, width, scale));
    if (png) return png;

    const reducedPng = await withIsolatedPage(browser, html, width, 1, signal, (world) => capturePng(world, width, 1));
    if (!reducedPng) throw new Error("Unable to capture long PNG");
    return reducedPng;
  } catch (error) {
    requestSignal?.throwIfAborted();
    if (deadline.aborted) throw new HtmlExportTimeoutError("HTML export timed out");
    throw error;
  } finally {
    activeExports--;
    if (activeExports === 0 && sharedBrowser) {
      idleCloseTimer = setTimeout(() => { void closeHtmlExportBrowser(); }, IDLE_BROWSER_CLOSE_MS);
      idleCloseTimer.unref();
    }
  }
}
