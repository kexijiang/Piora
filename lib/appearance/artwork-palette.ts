import type { ThemePalette } from "./theme-colors";

function swatch(hue: number, saturation: number, lightness: number) {
  const a = saturation * Math.min(lightness, 1 - lightness);
  return "#" + [0, 8, 4].map(n => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16).padStart(2, "0");
  }).join("");
}

// Include the WCAG offset so ratios are simple divisions.
function luminance(hex: string) {
  const linear = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.05 + 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

// A small, alpha-weighted hue histogram keeps white margins from drowning
// out the subject. Circular means keep reds on either side of 0° together.
export function artworkPalette(pixels: Uint8ClampedArray): { theme: "light" | "dark"; colors: ThemePalette } | null {
  const bins = Array.from({ length: 24 }, () => ({ x: 0, y: 0, weight: 0 }));
  let coverage = 0, luma = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const a = pixels[i + 3] / 255;
    if (a < 0.1) continue;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    coverage += a;
    luma += (0.2126 * r + 0.7152 * g + 0.0722 * b) * a;
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread < 10) continue;
    const angle = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
    const bin = bins[(Math.round(angle * 12 / Math.PI) + 24) % 24];
    const weight = a * Math.sqrt(spread / 255);
    bin.weight += weight;
    bin.x += Math.cos(angle) * weight;
    bin.y += Math.sin(angle) * weight;
  }
  if (!coverage) return null;
  const best = bins.reduce((a, b) => a.weight >= b.weight ? a : b);
  const neutral = best.weight < coverage * 0.005;
  const hue = neutral ? 216 : (Math.atan2(best.y, best.x) * 180 / Math.PI + 360) % 360;
  const dark = luma / coverage < 136;
  const tint = neutral ? 0 : 1;
  const bg = swatch(hue, tint * 0.46, dark ? 0.10 : 0.965);
  const panel = swatch(hue, tint * 0.28, dark ? 0.155 : 0.99);
  // Accent is also used as link text. Yellow and green at the same HSL
  // lightness as blue can be nearly invisible against a light panel.
  const surfaces = [luminance(bg), luminance(panel)];
  function readable(saturation: number, start: number, minimum: number) {
    const end = dark ? 1 : 0;
    for (let i = 0; i < 16; i++) {
      const color = swatch(hue, saturation, start + (end - start) * i / 16);
      const level = luminance(color);
      if (surfaces.every(base => (dark ? level / base : base / level) >= minimum)) return color;
    }
    return dark ? "#ffffff" : "#000000";
  }
  return {
    theme: dark ? "dark" : "light",
    colors: {
      bg, panel,
      text: readable(tint * 0.26, dark ? 0.94 : 0.145, 7),
      accent: readable(neutral ? 0.32 : 0.64, dark ? 0.72 : 0.42, 4.5),
    },
  };
}

export async function sampleArtwork(blob: Blob) {
  const bitmap = await createImageBitmap(blob, { resizeWidth: 64, resizeHeight: 64, resizeQuality: "medium" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, 64, 64);
    return artworkPalette(ctx.getImageData(0, 0, 64, 64).data);
  } finally {
    bitmap.close();
  }
}
