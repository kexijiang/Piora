// All coordinates are in the original artwork, before cover cropping.
export const tau = Math.PI * 2;
export const flame = "#ff963c";
export const gold = "#ffda86";
export const ice = "#96dcff";
export const teal = "#54ddd6";
export const white = "#fffdf5";

export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const wrap = (x: number) => x - Math.floor(x);
export const peak = (x: number, width: number) => Math.exp(-(x * x) / (width * width));

export function smooth(start: number, end: number, value: number) {
  const amount = clamp((value - start) / (end - start));
  return amount * amount * (3 - 2 * amount);
}

// Keep particle trajectories stable across re-renders and resizes.
const seed = (i: number) => wrap(6871.746 * Math.sin(124.123 + i * 31.47));
export const dust = Array.from({ length: 176 }, (_, i) =>
  [seed(i + 9), seed(i + 561), seed(i + 817), seed(i + 2167), seed(i + 5343)] as const);

type Path = readonly (readonly number[])[];

export function pathPoint(path: Path, u: number): [number, number] {
  const q = clamp(u) * (path.length - 1);
  const left = Math.min(path.length - 2, Math.floor(q));
  const a = path[left];
  const b = path[left + 1];
  return [a[0] + (b[0] - a[0]) * (q - left), a[1] + (b[1] - a[1]) * (q - left)];
}

export function createBrush(c: CanvasRenderingContext2D) {
  const glowSprites = new Map<string, HTMLCanvasElement>();
  let accent: string | undefined;
  function setAccent(color?: string) {
    if (accent === color) return;
    accent = color;
    glowSprites.clear();
  }

  function halo(x: number, y: number, r: number, color: string, alpha: number, aspect = 1) {
    if (alpha < 0.002 || r <= 0) return;
    if (accent && color !== white) color = accent;
    let stamp = glowSprites.get(color);
    if (!stamp) {
      stamp = document.createElement("canvas");
      stamp.width = stamp.height = 128;
      const g = stamp.getContext("2d");
      if (!g) return;
      const gradient = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      for (const [offset, opacity] of [[0, "ff"], [0.13, "c4"], [0.36, "6e"], [0.64, "29"], [1, "00"]] as const) {
        gradient.addColorStop(offset, color + opacity);
      }
      g.fillStyle = gradient;
      g.fillRect(0, 0, 128, 128);
      glowSprites.set(color, stamp);
    }
    c.globalAlpha = clamp(alpha);
    c.drawImage(stamp, x - r, y - r * aspect, 2 * r, 2 * r * aspect);
  }

  function dot(x: number, y: number, r: number, color: string, alpha: number) {
    if (alpha < 0.004 || r <= 0) return;
    c.globalAlpha = clamp(alpha);
    c.fillStyle = color;
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    c.fill();
  }

  function line(x: number, y: number, u: number, v: number, width: number, color: string, alpha: number) {
    if (alpha < 0.003 || width <= 0) return;
    c.globalAlpha = clamp(alpha);
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(u, v);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }

  function ray(x: number, y: number, r: number, color: string, alpha: number, theta = 0) {
    if (alpha <= 0.002 || r <= 0) return;
    halo(x, y, r * 1.9, color, 0.37 * alpha);
    halo(x, y, r * 0.49, white, 0.97 * alpha);
    c.save();
    c.translate(x, y);
    c.rotate(theta);
    c.fillStyle = white;
    c.globalAlpha = clamp(alpha * 0.85);
    for (let j = 0; j < 2; j++) {
      c.beginPath();
      c.moveTo(-r, 0);
      c.quadraticCurveTo(0, -r * 0.06, r, 0);
      c.quadraticCurveTo(0, r * 0.06, -r, 0);
      c.fill();
      c.rotate(Math.PI / 2);
      c.scale(0.7, 1);
    }
    c.restore();
  }

  function comet(path: Path, u: number, tail: number, size: number, color: string, alpha: number) {
    if (alpha < 0.001 || u < 0 || u > 1 + tail) return;
    let [x, y] = pathPoint(path, u);
    for (let j = 1; j <= 32; j++) {
      const v = j / 32;
      const [x1, y1] = pathPoint(path, u - tail * v);
      if (x !== x1 || y !== y1) {
        line(x, y, x1, y1, size * (1 - v) * 3.8, color, alpha * (1 - v) * 0.17);
        line(x, y, x1, y1, size * (1 - v), color, alpha * (1 - v) * 0.94);
      }
      x = x1;
      y = y1;
    }
    if (u <= 1) {
      [x, y] = pathPoint(path, u);
      halo(x, y, 13 * size, color, alpha * 0.6);
      dot(x, y, 1.1 * size, white, alpha);
    }
  }

  function petal(x: number, y: number, r: number, rot: number, phase: number, color: string, alpha: number) {
    if (alpha < 0.01) return;
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    c.scale(r, Math.max(0.18, Math.abs(Math.cos(phase))) * r);
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = clamp(alpha);
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(-1, 0);
    c.bezierCurveTo(-0.7, -0.55, 0.44, -0.55, 1, -0.08);
    c.bezierCurveTo(0.22, 0.48, -0.48, 0.64, -1, 0);
    c.fill();
    line(-0.8, 0, 0.72, -0.06, 0.065, "#ffdfc8", alpha * 0.56);
    c.restore();
  }

  return { c, halo, line, dot, ray, comet, petal, setAccent };
}

export interface ChuhuaFrame {
  brush: ReturnType<typeof createBrush>;
  t: number;
  age: number;
  active: number;
  speed: number;
  wind: number;
  rain: number;
  flurry: number;
  px: number;
  py: number;
  sx: number;
  sy: number;
}
