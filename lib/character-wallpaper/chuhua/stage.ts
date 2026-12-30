import { hexToRgb } from "../../three-wallpaper/presets";
import { computeCoverProjection } from "../../three-wallpaper/projection";
import { attachCharacterStage, type CharacterStage } from "../stage-host";
import { createBrush, peak, smooth, type ChuhuaFrame } from "./drawing";
import { drawEclipse } from "./eclipse";
import { drawPhoenix } from "./phoenix";
import { drawSpring } from "./spring";
import { drawSword } from "./sword";
import type { ChuhuaTheme } from "./themes";
import { drawTrain } from "./train";
import { drawWhale } from "./whale";

const scenes = {
  whale: drawWhale,
  phoenix: drawPhoenix,
  sword: drawSword,
  eclipse: drawEclipse,
  train: drawTrain,
  spring: drawSpring,
} satisfies Record<ChuhuaTheme["scene"], (frame: ChuhuaFrame) => void>;

// The original image stays on the CSS background. Only the transparent foreground
// is redrawn, so the static fallback and the moving layer share the same crop.
function createScene(canvas: HTMLCanvasElement, theme: ChuhuaTheme): CharacterStage {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D is unavailable for this wallpaper.");
  const draw = scenes[theme.scene];
  const frame: ChuhuaFrame = {
    brush: createBrush(context),
    t: 0, age: 20, active: 0, speed: 0,
    wind: 0, rain: 0, flurry: 0,
    px: 0, py: 0, sx: 0, sy: 0,
  };

  let scaleX = 1;
  let scaleY = 1;
  let left = 0;
  let top = 0;
  return {
    effectIds: [`chuhua-${theme.scene}`],
    setAccent: frame.brush.setAccent,
    triggerCue() {
      frame.age = 0;
    },
    resize(width, height) {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1_600_000 / (width * height)));
      const w = Math.max(1, Math.floor(width * ratio));
      const h = Math.max(1, Math.floor(height * ratio));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;

      // Project in CSS pixels first to avoid rounding drift at fractional DPR.
      const crop = computeCoverProjection({
        artworkWidth: 1672,
        artworkHeight: 941,
        viewportWidth: width,
        viewportHeight: height,
        focusX: theme.focusX,
        focusY: theme.focusY,
      });
      scaleX = crop.coverScale * w / width;
      scaleY = crop.coverScale * h / height;
      left = -crop.cropLeft * scaleX;
      top = -crop.cropTop * scaleY;
    },
    render({ elapsed, delta, pointerX, pointerY, pointerActive, mood }) {
      frame.t = elapsed;
      frame.age += delta;
      const age = frame.age;
      const working = mood.agentMood === "running" || mood.agentMood === "waiting";
      frame.speed += (Number(working) - frame.speed) * (1 - Math.exp(-delta * 4));
      frame.active = smooth(0, 0.28, age) * (1 - smooth(1.65, 2.95, age));
      frame.wind += delta * (0.9 + 0.44 * mood.energy + 0.38 * frame.speed + 0.6 * frame.active);
      // The train rain reverses, and the sword holds the snow before releasing it.
      frame.rain += delta * (0.9 + 0.25 * mood.energy - 3.4 * frame.active);
      frame.flurry += delta * smooth(0.55, 0.93, age) * (1.04 + 0.86 * frame.speed + 2.71 * peak(age - 0.97, 0.38));
      frame.px = pointerX * pointerActive;
      frame.py = pointerY * pointerActive;
      frame.sx = 13 * frame.px;
      frame.sy = 8 * frame.py;

      context.resetTransform();
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(scaleX, 0, 0, scaleY, left, top);
      context.lineCap = "round";
      context.globalCompositeOperation = "screen";
      context.globalAlpha = 1;
      draw(frame);
      return true;
    },
    dispose() {
      canvas.width = canvas.height = 0;
    },
  };
}

export function mountChuhuaWallpaper(theme: ChuhuaTheme, signal: AbortSignal) {
  if (signal.aborted) return;
  const canvas = document.createElement("canvas");
  canvas.dataset.chuhuaWallpaper = theme.scene;
  attachCharacterStage(canvas, createScene(canvas, theme), {
    id: theme.id,
    tier: "canvas-2d",
    focusX: theme.focusX,
    accentColor: hexToRgb(theme.colors.accent),
    secondaryColor: hexToRgb(theme.colors.panel),
  }, signal);
}
