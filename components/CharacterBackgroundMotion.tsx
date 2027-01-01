import { useEffect } from "react";
import type { BackgroundPreset } from "@/lib/backgrounds";
import { CLAUDE_PUPPET_PRESET_IDS, isThreeCharacterWallpaper } from "@/lib/three-wallpaper/presets";
import { setCharacterMotionFailure } from "@/lib/character-wallpaper/motion-status";
import { findChuhuaTheme } from "@/lib/character-wallpaper/chuhua/themes";

function mountKittyBlinkOverlay(signal: AbortSignal) {
  const ART_W = 1672;
  const ART_H = 941;
  const S = ART_W / 1344;
  const SY = ART_H / 756;
  const EYE_CX = 1073 * S;
  const EYE_CY = 507 * SY;
  const EYE_W = 15 * S;
  const EYE_H = 21 * SY;

  const canvas = document.createElement("canvas");
  canvas.className = "character-background-motion";
  canvas.setAttribute("data-kitty-blink", "true");
  canvas.setAttribute("data-ready", "true");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.zIndex = "0";
  canvas.style.visibility = "visible";
  canvas.style.opacity = "1";
  document.body.appendChild(canvas);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return;
  }

  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let blinkStart = 0;
  // Classic Sanrio Hello Kitty wink: 110ms close -> 320ms cute hold -> 130ms open (total 560ms).
  const CLOSE_MS = 110;
  const HOLD_MS = 320;
  const OPEN_MS = 130;
  const TOTAL_MS = CLOSE_MS + HOLD_MS + OPEN_MS;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const smoothstep = (x: number) => x * x * (3 - 2 * x);

  const getHost = () =>
    document.querySelector<HTMLCanvasElement>('canvas[data-character-background="character-kitty-sakura-desk"]');

  const syncPlacement = () => {
    const host = getHost();
    if (host && host.parentElement && (canvas.parentElement !== host.parentElement || host.nextElementSibling !== canvas)) {
      host.after(canvas);
    }
    const w = host?.clientWidth || window.innerWidth + 64;
    const h = host?.clientHeight || window.innerHeight + 64;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = Math.max(1, Math.round(w * dpr));
    const nextH = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW;
      canvas.height = nextH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  };

  const resize = () => {
    syncPlacement();
  };

  const drawBlink = (amount: number) => {
    const { w, h } = syncPlacement();
    ctx.clearRect(0, 0, w, h);
    if (amount <= 0.02) return;

    const FOCUS_X = 0.8;
    const FOCUS_Y = 0.5;
    const scale = Math.max(w / ART_W, h / ART_H);
    const visibleWidth = w / scale;
    const visibleHeight = h / scale;
    const cropLeft = (ART_W - visibleWidth) * FOCUS_X;
    const cropTop = (ART_H - visibleHeight) * FOCUS_Y;
    const cx = (EYE_CX - cropLeft) * scale;
    const cy = (EYE_CY - cropTop) * scale;

    // Erase the static left eye with seamless face white (tight enough to preserve cheek blush).
    const eraseRx = (EYE_W * 0.5 + 2.0 * S) * scale;
    const eraseRy = (EYE_H * 0.5 + 1.8 * SY) * scale;
    ctx.save();
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.ellipse(cx, cy, eraseRx, eraseRy, 0, 0, Math.PI * 2);
    ctx.fill();

    // Morph smoothly between the vertical oval eye and Sanrio's iconic happy wink arc (⌒),
    // tilted +4.5° to match Kitty's head angle.
    const close = smoothstep(clamp01(amount));
    ctx.translate(cx, cy);
    ctx.rotate((4.5 * Math.PI) / 180);
    if (close < 0.45) {
      const k = close / 0.45;
      const eyeRx = (EYE_W * 0.5) * (1 + k * 0.14) * scale;
      const eyeRy = Math.max(2.0 * SY * scale, (EYE_H * 0.5) * (1 - k * 0.8) * scale);
      ctx.fillStyle = "rgb(137, 82, 93)";
      ctx.beginPath();
      ctx.ellipse(0, 0, eyeRx, eyeRy, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const k = (close - 0.45) / 0.55;
      const halfW = (7.8 + k * 1.7) * S * scale;
      const archH = (1.5 + k * 4.0) * S * scale;
      const baseY = (1.2 + k * 1.3) * S * scale;
      ctx.strokeStyle = "rgb(137, 82, 93)";
      ctx.lineWidth = Math.max(2.2, 3.6 * S * scale);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-halfW, baseY);
      ctx.quadraticCurveTo(0, baseY - archH * 2, halfW, baseY);
      ctx.stroke();
    }
    ctx.restore();
  };

  const animate = (now: number) => {
    if (signal.aborted) return;
    const elapsed = now - blinkStart;
    let amount = 0;
    if (elapsed < CLOSE_MS) {
      amount = elapsed / CLOSE_MS;
    } else if (elapsed < CLOSE_MS + HOLD_MS) {
      amount = 1;
    } else if (elapsed < TOTAL_MS) {
      amount = 1 - (elapsed - CLOSE_MS - HOLD_MS) / OPEN_MS;
    }
    drawBlink(amount);
    if (elapsed < TOTAL_MS) {
      raf = requestAnimationFrame(animate);
    } else {
      drawBlink(0);
      schedule();
    }
  };

  const schedule = (initial = false) => {
    if (signal.aborted) return;
    const delay = initial ? 2500 : 5500 + Math.random() * 4000;
    timer = setTimeout(() => {
      if (signal.aborted) return;
      blinkStart = performance.now();
      raf = requestAnimationFrame(animate);
    }, delay);
  };

  resize();
  window.addEventListener("resize", resize);
  schedule(true);

  signal.addEventListener("abort", () => {
    cancelAnimationFrame(raf);
    if (timer) clearTimeout(timer);
    window.removeEventListener("resize", resize);
    canvas.remove();
  }, { once: true });
}

export function CharacterBackgroundMotion({ preset }: { preset: BackgroundPreset }) {
  const { id, asset } = preset;

  useEffect(() => {
    if (document.documentElement.classList.contains("desktop-pet-document")) return;
    const isPuppet = CLAUDE_PUPPET_PRESET_IDS.has(id);
    const isThreeStage = isThreeCharacterWallpaper(id);
    const chuhua = findChuhuaTheme(id);
    if (!isPuppet && !isThreeStage && !chuhua) return;

    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    let stop: (() => void) | undefined;

    function updateMotion() {
      stop?.();
      stop = undefined;
      setCharacterMotionFailure(null);
      if (!motion.matches) return;

      const controller = new AbortController();
      stop = () => controller.abort();
      const reportFailure = (error: unknown) => {
        if (controller.signal.aborted) return;
        setCharacterMotionFailure(id);
        const action = isPuppet ? "load character puppet wallpaper" : "mount dynamic character wallpaper";
        console.warn(`[piora] Failed to ${action} (${id}):`, error);
      };

      if (chuhua) {
        void import("@/lib/character-wallpaper/chuhua/stage")
          .then(({ mountChuhuaWallpaper }) => {
            if (!controller.signal.aborted) mountChuhuaWallpaper(chuhua, controller.signal);
          })
          .catch(reportFailure);
        return;
      }

      if (isPuppet) {
        void import("@/lib/character-wallpaper/puppet-wallpaper")
          .then(({ mountPuppetWallpaper }) => {
            if (!controller.signal.aborted) {
              const folder = id.slice("character-".length);
              return mountPuppetWallpaper(
                id,
                "/themes/character-backgrounds/claude-live/" + folder,
                controller.signal,
              );
            }
          })
          .catch(reportFailure);
        return;
      }

      void import("@/lib/three-wallpaper/mount-three-wallpaper")
        .then(async ({ mountThreeCharacterWallpaper }) => {
          if (controller.signal.aborted) return;
          await mountThreeCharacterWallpaper({
            preset: { id, asset },
            signal: controller.signal,
            onFailure: reportFailure,
          });
          if (!controller.signal.aborted && id === "character-kitty-sakura-desk") {
            mountKittyBlinkOverlay(controller.signal);
          }
        })
        .catch(reportFailure);
    }

    motion.addEventListener("change", updateMotion);
    updateMotion();
    return () => {
      motion.removeEventListener("change", updateMotion);
      stop?.();
    };
  }, [asset, id]);

  return null;
}
