import { randomBytes } from "node:crypto";
import type { Browser } from "playwright-core";
import { loadLocalThreeRuntimePack } from "../custom-script/local-runtime.ts";
import { buildCustomThreeSandboxSrcdoc } from "../custom-script/sandbox-document.ts";
import type { GeneratedTheme } from "./contract.ts";

export type ThemeCapture =
  | { kind: "frame"; jpeg: string }
  | { kind: "unavailable" }
  | { kind: "invalid"; reason: "blank" | "timeout" | "runtime" }
  | { kind: "invalid"; reason: "shader"; diagnostic: string };

// A script can write arbitrary console text. Only forward a recognized error
// category and a bounded identifier that already occurs in its own source.
function shaderDiagnostic(log: string, source: string): string | undefined {
  if (!log.startsWith("THREE.WebGLProgram: Shader Error")) return;
  const match = /ERROR:\s*\d+:\d+:\s*'([A-Za-z_]\w{0,47})'\s*:\s*([^\r\n]{1,150})/.exec(log.slice(0, 4096));
  if (match && source.includes(match[1])) {
    const [, symbol, message] = match;
    if (/reserved word/i.test(message)) return `"${symbol}" is a reserved GLSL word. Rename the variable and all its references.`;
    if (/undeclared identifier/i.test(message)) return `"${symbol}" is undeclared in the shader. Check scope, names and uniforms.`;
    if (/no matching overloaded function/i.test(message)) return `Check the number and types of arguments to "${symbol}" in GLSL.`;
    if (/syntax error/i.test(message)) return `Check GLSL syntax near "${symbol}".`;
  }
  return "Check GLSL syntax, types and shader inputs.";
}

async function launchIsolatedBrowser(signal: AbortSignal): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  const executablePath = process.env.PIORA_BROWSER_EXECUTABLE?.trim();
  const choices = executablePath ? [{ executablePath }]
    : process.platform === "win32" ? [{ channel: "msedge" }, { channel: "chrome" }]
    : [{}, { channel: "chrome" }];
  for (const choice of choices) {
    signal.throwIfAborted();
    try {
      return await chromium.launch({
        ...choice, headless: true, chromiumSandbox: true, timeout: 6_000,
        args: ["--disable-background-networking", "--disable-component-update"],
      });
    } catch { /* Try another installed browser. Never download a browser for a theme. */ }
  }
  throw new Error("No local browser for wallpaper review");
}

/**
 * A fresh, offline, cookie-free page with one sandboxed canvas. No desktop capture,
 * app tab, shared browser profile, chat, filesystem URL or remote debugging endpoint.
 */
export async function captureTheme(theme: GeneratedTheme, signal: AbortSignal): Promise<ThemeCapture> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(32_000)]);
  deadline.throwIfAborted();
  let browser: Browser | undefined;
  const close = () => { void browser?.close().catch(() => {}); };
  deadline.addEventListener("abort", close, { once: true });
  try {
    const pack = await loadLocalThreeRuntimePack();
    browser = await launchIsolatedBrowser(deadline);
    deadline.throwIfAborted();
    const width = 960, height = 540;
    const page = await browser.newPage({
      offline: true, serviceWorkers: "block", viewport: { width, height }, deviceScaleFactor: 1,
    });
    let diagnostic: string | undefined;
    page.on("console", message => {
      if (!diagnostic && message.type() === "error") diagnostic = shaderDiagnostic(message.text(), theme.source);
    });
    // Chromium needs a site for an opaque srcdoc's dedicated worker. Fulfill the
    // document in memory, even offline, and deny every other request.
    const site = "https://theme-preview.invalid/";
    await page.route("**/*", route => route.request().url() === site
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" })
      : route.abort());
    await page.goto(site, { timeout: 4_000 });
    const token = randomBytes(16).toString("hex");
    const result = await page.evaluate(async input => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.referrerPolicy = "no-referrer";
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
      document.body.style.background = input.dark ? "#101218" : "#f8f9fc";
      const runtime = Uint8Array.from(atob(input.pack), c => c.charCodeAt(0)).buffer;
      return new Promise<"ready" | "unavailable" | "blank" | "timeout" | "runtime">(resolve => {
        let started = false;
        const timer = setTimeout(() => resolve("unavailable"), 18_000);
        window.addEventListener("message", event => {
          if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.token !== input.token) return;
          const data = event.data;
          if (data.type === "bridge-ready" && !started) {
            started = true;
            frame.contentWindow!.postMessage({
              token: input.token, type: "init", width: input.width, height: input.height, dpr: 1,
              isDark: input.dark, accentColor: input.accent, paused: false, reducedMotion: false,
              capturePoster: true, userScriptSource: input.source, threeRuntimeBuffer: runtime,
            }, "*", [runtime]);
          } else if (data.type === "ready" && data.poster instanceof Blob) {
            // Wait for live animation, including update() failures after the first frame.
            clearTimeout(timer);
            setTimeout(() => resolve("ready"), 900);
          } else if (data.type === "unsupported") {
            resolve("unavailable");
          } else if (data.type === "error") {
            const message = String(data.message);
            if (/creating WebGL|WebGL.*not supported/i.test(message)) resolve("unavailable");
            else if (/blank frame/.test(message)) resolve("blank");
            else if (/timed out/.test(message)) resolve("timeout");
            else resolve("runtime");
          }
        });
        frame.srcdoc = input.doc;
        document.body.appendChild(frame);
      });
    }, {
      token, width, height, source: theme.source, dark: theme.mode === "dark",
      accent: [1, 3, 5].map(i => Number.parseInt(theme.accent.slice(i, i + 2), 16) / 255),
      pack: Buffer.from(pack).toString("base64"), doc: buildCustomThreeSandboxSrcdoc(token),
    });
    deadline.throwIfAborted();
    if (result === "unavailable") return { kind: "unavailable" };
    if (diagnostic) return { kind: "invalid", reason: "shader", diagnostic };
    if (result !== "ready") return { kind: "invalid", reason: result };
    const image = await page.screenshot({ type: "jpeg", quality: 88, timeout: 4_000 });
    deadline.throwIfAborted();
    return { kind: "frame", jpeg: image.toString("base64") };
  } catch {
    signal.throwIfAborted();
    return { kind: "unavailable" };
  } finally {
    deadline.removeEventListener("abort", close);
    await browser?.close().catch(() => {});
  }
}
