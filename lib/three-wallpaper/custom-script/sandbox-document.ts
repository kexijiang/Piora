/**
 * Builds the trusted minimal HTML srcdoc for the opaque-origin sandbox iframe
 * (`sandbox="allow-scripts"`, NO `allow-same-origin`).
 *
 * Security invariants:
 * - Strict CSP blocks all network access (`connect-src 'none'`), external scripts,
 *   images, frames, fonts, objects, and form actions.
 * - User JavaScript NEVER executes in Piora's main renderer nor inside the iframe's
 *   DOM world; it runs exclusively inside a Dedicated Worker created from a
 *   Blob URL, rendering via OffscreenCanvas.
 * - The iframe bridge enforces init + heartbeat watchdogs and can immediately
 *   `worker.terminate()` on timeout, error, switch, or unmount.
 */
export const CUSTOM_THREE_INIT_TIMEOUT_MS = 12_000;

export function buildCustomThreeSandboxSrcdoc(
  sessionToken: string,
  options?: { readonly initTimeoutMs?: number },
): string {
  const safeToken = JSON.stringify(sessionToken).replace(/</g, "\\u003c");
  const initTimeoutMs = Math.max(
    1_000,
    Math.min(30_000, Math.round(options?.initTimeoutMs ?? CUSTOM_THREE_INIT_TIMEOUT_MS)),
  );
  const initTimeoutSecondsLabel = Number.isInteger(initTimeoutMs / 1000)
    ? `${initTimeoutMs / 1000}s`
    : `${(initTimeoutMs / 1000).toFixed(1)}s`;

  // A classic Blob worker can dynamically load ESM within this opaque origin.
  const workerSource = /* js */ `
(() => {
let send;
const requestFrame = self.requestAnimationFrame.bind(self);
const cancelFrame = self.cancelAnimationFrame.bind(self);
let instance = null;
let rafId = null;
let lastNow = 0;
let elapsed = 0;
let width = 1;
let height = 1;
let dpr = 1;
let paused = false;
let reducedMotion = false;
let latestState = {
  pointerX: 0,
  pointerY: 0,
  pointerActive: 0,
  mood: "idle",
  directorState: "idle",
  energy: 0.2,
  companionCount: 0,
  ripple: 0,
  paused: false,
};

function safeErrorText(err) {
  const raw = err && typeof err === "object" && "message" in err ? String(err.message) : String(err || "Unknown error");
  return raw.replace(/[\\r\\n]+/g, " ").slice(0, 240);
}

self.addEventListener("error", (event) => {
  event.preventDefault();
  send?.({ type: "error", message: safeErrorText(event.error || event.message) });
});

self.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  send?.({ type: "error", message: safeErrorText(event.reason) });
});

function stopLoop() {
  if (rafId !== null) {
    cancelFrame(rafId);
    rafId = null;
  }
  lastNow = 0;
}

function tick(now) {
  rafId = null;
  if (!instance || paused || reducedMotion) return;
  if (lastNow === 0) lastNow = now;
  const rawDelta = (now - lastNow) / 1000;
  // Cap at ~30fps to match Piora's low-power wallpaper clock
  if (rawDelta < 0.031) {
    rafId = requestFrame(tick);
    return;
  }
  lastNow = now;
  const delta = Math.min(rawDelta, 0.1);
  elapsed += delta;
  try {
    instance.update({
      elapsed,
      delta,
      width,
      height,
      pointerX: latestState.pointerX,
      pointerY: latestState.pointerY,
      pointerActive: latestState.pointerActive,
      mood: latestState.mood,
      directorState: latestState.directorState,
      energy: latestState.energy,
      companionCount: latestState.companionCount,
      ripple: latestState.ripple,
      paused,
    });
  } catch (err) {
    stopLoop();
    send({ type: "error", message: "update() failed: " + safeErrorText(err) });
    return;
  }
  rafId = requestFrame(tick);
}

function syncLoop() {
  if (!instance || paused || reducedMotion) {
    stopLoop();
    return;
  }
  if (rafId === null) {
    rafId = requestFrame(tick);
  }
}

function unpackThree(buffer) {
  const view = new DataView(buffer);
  const coreLen = view.getUint32(0, true);
  if (coreLen === 0 || 4 + coreLen >= buffer.byteLength) {
    throw new Error("Invalid bundled Three.js runtime");
  }
  const decoder = new TextDecoder("utf-8");
  const coreSource = decoder.decode(new Uint8Array(buffer, 4, coreLen));
  const moduleSource = decoder.decode(new Uint8Array(buffer, 4 + coreLen));
  return { coreSource, moduleSource };
}

async function handleHostMessage(event) {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "ping") {
    send({ type: "pong", seq: msg.seq });
    return;
  }

  if (msg.type === "resize") {
    width = Math.max(1, Number(msg.width) || 1);
    height = Math.max(1, Number(msg.height) || 1);
    dpr = msg.dpr;
    if (instance && typeof instance.resize === "function") {
      try {
        instance.resize(width, height, dpr);
      } catch (err) {
        send({ type: "error", message: "resize() failed: " + safeErrorText(err) });
      }
    }
    return;
  }

  if (msg.type === "state") {
    latestState = {
      pointerX: Number(msg.pointerX) || 0,
      pointerY: Number(msg.pointerY) || 0,
      pointerActive: Number(msg.pointerActive) || 0,
      mood: typeof msg.mood === "string" ? msg.mood : "idle",
      directorState: typeof msg.directorState === "string" ? msg.directorState : "idle",
      energy: Number(msg.energy) || 0,
      companionCount: Number(msg.companionCount) || 0,
      ripple: Number(msg.ripple) || 0,
      paused: Boolean(msg.paused),
    };
    paused = latestState.paused;
    reducedMotion = Boolean(msg.reducedMotion);
    syncLoop();
    return;
  }

  if (msg.type === "greet") {
    if (instance && typeof instance.onGreet === "function") {
      try {
        instance.onGreet();
      } catch (err) {
        send({ type: "error", message: "onGreet() failed: " + safeErrorText(err) });
      }
    }
    return;
  }

  if (msg.type === "init") {
    let coreUrl = null;
    let moduleUrl = null;
    let userUrl = null;
    try {
      const canvas = msg.canvas;
      width = Math.max(1, Number(msg.width) || 1);
      height = Math.max(1, Number(msg.height) || 1);
      dpr = msg.dpr;
      paused = Boolean(msg.paused);
      reducedMotion = Boolean(msg.reducedMotion);

      // Compatibility shim: OffscreenCanvas lacks .style, so standard renderer.setSize(w, h)
      // without the 3rd \`false\` argument will not throw inside the Worker.
      if (!canvas.style) {
        canvas.style = { width: "", height: "" };
      }

      const { coreSource, moduleSource } = unpackThree(msg.threeRuntimeBuffer);
      coreUrl = URL.createObjectURL(new Blob([coreSource], { type: "text/javascript" }));
      const patchedModule = moduleSource.replaceAll("'./three.core.js'", JSON.stringify(coreUrl));
      moduleUrl = URL.createObjectURL(new Blob([patchedModule], { type: "text/javascript" }));
      const THREE = await import(moduleUrl);

      userUrl = URL.createObjectURL(new Blob([msg.userScriptSource], { type: "text/javascript" }));
      const userModule = await import(userUrl);

      const factory = userModule.default || userModule.createEffect || userModule.createBackground;
      if (typeof factory !== "function") {
        throw new Error("Script must export a default function createEffect(ctx)");
      }

      const created = await factory({
        THREE,
        canvas,
        width,
        height,
        dpr,
        isDark: Boolean(msg.isDark),
        accentColor: Array.isArray(msg.accentColor) ? msg.accentColor : [0.72, 0.64, 0.96],
        reducedMotion,
      });

      if (!created || typeof created.update !== "function") {
        throw new Error("createEffect(ctx) must return an object with an update(frame) method");
      }
      instance = created;

      // Paint one initial frame immediately so readiness is observable.
      if (!reducedMotion || msg.capturePoster) {
        instance.update({
          elapsed: 0.016,
          delta: 0.016,
          width,
          height,
          pointerX: 0,
          pointerY: 0,
          pointerActive: 0,
          mood: latestState.mood,
          directorState: latestState.directorState,
          energy: latestState.energy,
          companionCount: latestState.companionCount,
          ripple: 0,
          paused,
        });
      }

      let poster;
      if (msg.capturePoster) {
        // Copy synchronously before WebGL clears the drawing buffer. Encode only
        // an actual canvas image, never arbitrary URLs supplied by a script.
        if (!canvas.width || !canvas.height || canvas.width * canvas.height > 6_000_000) {
          throw new Error("Invalid theme canvas size");
        }
        const still = new OffscreenCanvas(canvas.width, canvas.height);
        const ctx = still.getContext("2d");
        ctx.drawImage(canvas, 0, 0);
        const probe = new OffscreenCanvas(32, 18).getContext("2d");
        probe.drawImage(still, 0, 0, 32, 18);
        const pixels = probe.getImageData(0, 0, 32, 18).data;
        let variation = 0;
        for (let i = 4; i < pixels.length; i += 4) {
          if (pixels[i + 3] > 0) variation = Math.max(variation,
            Math.abs(pixels[i] - pixels[0]), Math.abs(pixels[i + 1] - pixels[1]), Math.abs(pixels[i + 2] - pixels[2]));
        }
        if (variation < 3) throw new Error("The theme rendered a blank frame");
        poster = await still.convertToBlob({ type: "image/webp", quality: 0.93 });
      }
      send({ type: "ready", poster });
      syncLoop();
    } catch (err) {
      send({ type: "error", message: safeErrorText(err) });
    } finally {
      if (userUrl) URL.revokeObjectURL(userUrl);
      if (moduleUrl) URL.revokeObjectURL(moduleUrl);
      if (coreUrl) URL.revokeObjectURL(coreUrl);
    }
  }
}

self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (!port) return;
  send = port.postMessage.bind(port);
  port.onmessage = handleHostMessage;
}, { once: true });
})();
`;

  const workerSourceJson = JSON.stringify(workerSource).replace(/</g, "\\u003c");

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${sessionToken}' blob:; worker-src blob:; style-src 'nonce-${sessionToken}'; connect-src 'none'; base-uri 'none'; form-action 'none';">
<style nonce="${sessionToken}">
:root { color-scheme: only light; }
html, body, canvas {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent;
  display: block;
}
</style>
</head>
<body>
<canvas id="stage"></canvas>
<script nonce="${sessionToken}">
(function () {
  var TOKEN = ${safeToken};
  var WORKER_SOURCE = ${workerSourceJson};
  var INIT_TIMEOUT_MS = ${initTimeoutMs};
  var HEARTBEAT_INTERVAL_MS = 2500;
  var HEARTBEAT_TIMEOUT_MS = 3000;

  var worker = null;
  var workerPort = null;
  var workerBlobUrl = null;
  var initTimer = null;
  var heartbeatInterval = null;
  var heartbeatTimeout = null;
  var heartbeatSeq = 0;
  var isPaused = false;
  var isReady = false;
  var terminated = false;

  function notifyHost(payload) {
    try {
      payload.token = TOKEN;
      window.parent.postMessage(payload, "*");
    } catch (_) {}
  }

  function clearTimers() {
    if (initTimer !== null) { clearTimeout(initTimer); initTimer = null; }
    if (heartbeatInterval !== null) { clearInterval(heartbeatInterval); heartbeatInterval = null; }
    if (heartbeatTimeout !== null) { clearTimeout(heartbeatTimeout); heartbeatTimeout = null; }
  }

  function killWorker() {
    clearTimers();
    if (workerPort) { workerPort.close(); workerPort = null; }
    if (worker) {
      try { worker.terminate(); } catch (_) {}
      worker = null;
    }
    if (workerBlobUrl) {
      try { URL.revokeObjectURL(workerBlobUrl); } catch (_) {}
      workerBlobUrl = null;
    }
  }

  function fail(type, message) {
    if (terminated) return;
    terminated = true;
    killWorker();
    notifyHost({ type: type, message: String(message || "Sandbox error").slice(0, 240) });
  }

  function startHeartbeat() {
    clearTimers();
    heartbeatInterval = setInterval(function () {
      if (!workerPort || isPaused || terminated) return;
      if (heartbeatTimeout !== null) return;
      var seq = ++heartbeatSeq;
      try {
        workerPort.postMessage({ type: "ping", seq: seq });
      } catch (_) {
        fail("error", "Worker channel closed");
        return;
      }
      heartbeatTimeout = setTimeout(function () {
        fail("error", "Custom script became unresponsive and was terminated");
      }, HEARTBEAT_TIMEOUT_MS);
    }, HEARTBEAT_INTERVAL_MS);
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== "object" || msg.token !== TOKEN) return;

    if (msg.type === "dispose") {
      terminated = true;
      killWorker();
      return;
    }

    if (msg.type === "init") {
      if (worker || terminated) return;
      var canvas = document.getElementById("stage");
      if (!canvas || typeof canvas.transferControlToOffscreen !== "function" || typeof Worker !== "function") {
        fail("unsupported", "Browser does not support OffscreenCanvas WebGL in a Dedicated Worker");
        return;
      }
      try {
        var offscreen = canvas.transferControlToOffscreen();
        workerBlobUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
        worker = new Worker(workerBlobUrl);
        var channel = new MessageChannel();
        workerPort = channel.port1;
        worker.postMessage(null, [channel.port2]);
      } catch (err) {
        fail("unsupported", err && err.message ? err.message : "Failed to start sandbox Worker");
        return;
      }

      isPaused = Boolean(msg.paused);
      workerPort.onmessage = function (ev) {
        var data = ev.data;
        if (!data || typeof data !== "object") return;
        if (data.type === "pong") {
          if (heartbeatTimeout !== null && data.seq === heartbeatSeq) {
            clearTimeout(heartbeatTimeout);
            heartbeatTimeout = null;
          }
          return;
        }
        if (data.type === "ready") {
          isReady = true;
          startHeartbeat();
          notifyHost({ type: "ready", poster: data.poster });
          return;
        }
        if (data.type === "error") {
          fail("error", data.message || "Custom script error");
        }
      };
      worker.onerror = function (ev) {
        fail("error", ev && ev.message ? ev.message : "Worker runtime error");
      };

      initTimer = setTimeout(function () {
        if (!isReady) {
          fail("error", "Custom script initialization timed out (>${initTimeoutSecondsLabel}) and was terminated");
        }
      }, INIT_TIMEOUT_MS);

      try {
        workerPort.postMessage({
          type: "init",
          canvas: offscreen,
          width: msg.width,
          height: msg.height,
          dpr: msg.dpr,
          isDark: msg.isDark,
          accentColor: msg.accentColor,
          paused: msg.paused,
          reducedMotion: msg.reducedMotion,
          threeRuntimeBuffer: msg.threeRuntimeBuffer,
          userScriptSource: msg.userScriptSource,
          capturePoster: msg.capturePoster === true,
        }, [offscreen, msg.threeRuntimeBuffer]);
      } catch (err) {
        fail("error", err && err.message ? err.message : "Failed to transfer OffscreenCanvas to Worker");
      }
      return;
    }

    if (!workerPort || terminated) return;
    if (msg.type === "state") {
      isPaused = Boolean(msg.paused);
      if (isPaused && heartbeatTimeout !== null) {
        clearTimeout(heartbeatTimeout);
        heartbeatTimeout = null;
      }
      workerPort.postMessage(msg);
      return;
    }
    if (msg.type === "resize" || msg.type === "greet") {
      workerPort.postMessage(msg);
    }
  });

  window.addEventListener("pagehide", killWorker, { once: true });
  notifyHost({ type: "bridge-ready" });
})();
</script>
</body>
</html>`;
}
