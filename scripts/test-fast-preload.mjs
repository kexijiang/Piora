import { chromium } from "playwright-core";

const wsEndpoint = process.env.PIORA_SHARED_BROWSER_WS_ENDPOINT;
const sharedChannel = process.env.PIORA_SHARED_BROWSER_CHANNEL || "";

const ALLOWED_KEYS = new Set(["headless", "channel", "timeout"]);

function canReuseSharedBrowser(options) {
  if (!wsEndpoint) return false;
  if (!options) return sharedChannel === "";
  if (typeof options !== "object") return false;
  if (options.headless === false) return false;
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined) continue;
    if (!ALLOWED_KEYS.has(key)) return false;
  }
  const requestedChannel = options.channel ?? "";
  if (requestedChannel && requestedChannel !== sharedChannel) return false;
  if (!requestedChannel && sharedChannel && process.platform !== "win32") return false;
  return true;
}

if (wsEndpoint && typeof chromium?.launch === "function" && !chromium.__pioraSharedPoolInstalled) {
  const originalLaunch = chromium.launch.bind(chromium);
  chromium.launch = async function launchWithSharedPool(options) {
    if (!canReuseSharedBrowser(options)) {
      return originalLaunch(options);
    }
    try {
      const connectOptions = typeof options?.timeout === "number" ? { timeout: options.timeout } : undefined;
      return await chromium.connect(wsEndpoint, connectOptions);
    } catch {
      return originalLaunch(options);
    }
  };
  chromium.__pioraSharedPoolInstalled = true;
}
