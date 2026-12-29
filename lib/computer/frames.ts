import sharp from "sharp";
import type { DesktopAction, DesktopCapture, DesktopPoint } from "./contracts";

type Input = Record<string, unknown>;
export interface Crop { left: number; top: number; width: number; height: number }

function integer(value: unknown, name: string, min = 0, max = 1000) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer in [${min},${max}]`);
  }
  return value;
}

export function point(crop: Crop, x: unknown, y: unknown): DesktopPoint {
  return {
    x: crop.left + Math.round(integer(x, "x") * (crop.width - 1) / 1000),
    y: crop.top + Math.round(integer(y, "y") * (crop.height - 1) / 1000),
  };
}

export function zoomCrop(crop: Crop, input: Input): Crop {
  const center = point(crop, input.x, input.y);
  const width = Math.ceil(crop.width / 2);
  const height = Math.ceil(crop.height / 2);
  if (width < 96 || height < 64) throw new Error("Already at maximum zoom");
  return {
    left: Math.max(crop.left, Math.min(crop.left + crop.width - width, center.x - Math.floor(width / 2))),
    top: Math.max(crop.top, Math.min(crop.top + crop.height - height, center.y - Math.floor(height / 2))),
    width, height,
  };
}

export function desktopAction(operation: string, input: Input, crop: Crop): DesktopAction {
  const pos = () => point(crop, input.x, input.y);
  switch (operation) {
    case "invoke": {
      if (typeof input.ref !== "string" || !input.ref || input.ref.length > 128) throw new Error("Expected a current control ref");
      return { kind: operation, ref: input.ref };
    }
    case "click": {
      const button = input.button ?? "left";
      if (button !== "left" && button !== "right") throw new Error("Unknown button");
      return { kind: operation, button, count: integer(input.count ?? 1, "count", 1, button === "right" ? 1 : 2) as 1 | 2, ...pos() };
    }
    case "drag": {
      const from = point(crop, input.fromX, input.fromY);
      return { kind: operation, fromX: from.x, fromY: from.y, ...pos() };
    }
    case "scroll": {
      const { direction } = input;
      if (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right") throw new Error("Invalid scroll direction");
      return { kind: operation, direction, amount: integer(input.amount ?? 3, "amount", 1, 10), ...pos() };
    }
    case "type": {
      const { text } = input;
      if (typeof text !== "string" || !text || text.length > 8000 || text.includes("\0")) throw new Error("Expected 1–8000 characters");
      return { kind: operation, text };
    }
    case "key": {
      // Some providers return ["Shift+Left"] for a single chord. Expand it
      // before applying the same modifier and system-shortcut checks.
      const raw = input.keys;
      const keys = Array.isArray(raw) && raw.length === 1 && typeof raw[0] === "string" && raw[0].length <= 67
        ? raw[0].split("+") : raw;
      if (!Array.isArray(keys) || !keys.length || keys.length > 4 ||
          !keys.every(k => typeof k === "string" && /^[a-z0-9]{1,16}$/i.test(k)) ||
          keys.slice(0,-1).some(k => !/^(ctrl|shift|alt)$/i.test(k)) ||
          keys.some(k => /^(win|windows|lwin|rwin|meta|printscreen|apps)$/i.test(k)) ||
          /^(alt\+(tab|esc|f4|space)|ctrl\+(shift\+)?esc|ctrl\+alt\+delete)$/i.test(keys.join("+"))) {
        throw new Error("Use an in-app key chord, e.g. keys=[\"Ctrl\",\"A\"]");
      }
      return { kind: operation, keys };
    }
    default: throw new Error("Unknown action. Use observe first.");
  }
}

export async function renderFrame(frame: DesktopCapture, crop: Crop) {
  const source = sharp(frame.image, { limitInputPixels: 64_000_000 });
  const { width, height } = await source.metadata();
  if (!width || !height || ![frame.width, frame.height].every(v => Number.isSafeInteger(v) && v > 0)) throw new Error("Invalid desktop frame");
  const left = Math.floor(crop.left * width / frame.width);
  const top = Math.floor(crop.top * height / frame.height);
  const cropped = crop.width < frame.width || crop.height < frame.height;
  // Magnify small editor text from the original pixels. A new crop never
  // resamples a previously enlarged image or changes the action coordinates.
  const limit = cropped ? Math.min(1568, 4 * Math.max(crop.width, crop.height)) : 1568;
  const view = source.extract({
    left, top,
    width: Math.ceil((crop.left + crop.width) * width / frame.width) - left,
    height: Math.ceil((crop.top + crop.height) * height / frame.height) - top,
  }).resize(limit, limit, { fit: "inside", withoutEnlargement: !cropped });
  let bytes = await view.clone().png().toBuffer();
  let mimeType = "image/png";
  if (bytes.length > 3 * 1024 * 1024) {
    bytes = await view.jpeg({ quality: 86 }).toBuffer();
    mimeType = "image/jpeg";
  }
  return { type: "image" as const, data: bytes.toString("base64"), mimeType };
}
