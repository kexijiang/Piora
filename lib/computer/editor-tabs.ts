import sharp from "sharp";
import type { DesktopCapture } from "./contracts";

export interface TabMarker { left: number; right: number; y: number; width: number }

/** LightEdit may hide the file name from both the window manager and UIA.
 * A unique blue selection rule under a tab is an additional veto, never
 * authorization. Do not infer document identity from arbitrary colored text. */
export async function editorTabMarker(frame: DesktopCapture): Promise<TabMarker | undefined> {
  const source = sharp(frame.image, { limitInputPixels: 64_000_000 });
  const { width, height } = await source.metadata();
  if (!width || !height || width < 320 || height < 160) return;
  const rows = Math.min(220, Math.ceil(height * .22));
  const data = await source.extract({ left: 0, top: 0, width, height: rows })
    .toColourspace("srgb").removeAlpha().raw().toBuffer();
  const lines: TabMarker[] = [];
  for (let y = 16; y < rows; y++) {
    let left = -1;
    for (let x = 0; x <= width; x++) {
      const i = (y * width + x) * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (x < width && b > 135 && g > 75 && b - r > 55 && b - g > 22) {
        if (left < 0) left = x;
      } else if (left >= 0) {
        if (x - left >= 56 && x - left < width * .65) lines.push({ left, right: x, y, width });
        left = -1;
      }
    }
  }
  if (lines.length < 2 || lines.length > 10) return;
  const first = lines[0];
  return lines.every((line, n) => line.y === first.y + n && Math.abs(line.left - first.left) <= 2 &&
    Math.abs(line.right - first.right) <= 2) ? first : undefined;
}

export function sameEditorTab(before: TabMarker, now?: TabMarker) {
  return !!now && before.width === now.width && Math.abs(before.y - now.y) <= 2 &&
    Math.abs(before.left - now.left) <= 4 && Math.min(before.right, now.right) > before.left + 40;
}
