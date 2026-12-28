import { clamp, dust, flame, gold, peak, smooth, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  cos,
  pow,
  sin
} = Math;

export function drawTrain(frame: ChuhuaFrame) {
  const { t, age, active, speed, wind, rain, px, py, sx, sy } = frame;
  const { c, comet, dot, halo, line, ray } = frame.brush;
  const beam = peak(age - 1.22, 0.49);
  halo(1011, 584, 112, "#ffab53", 0.15 + 0.38 * beam + 0.08 * sin(t * 1.46));
  halo(1002, 584, 233, "#ffd584", 0.13 + 0.35 * beam, 0.046);

  for (const [x, y] of [[1184, 304], [1346, 332]]) {
    halo(x, y, 18, "#ffad67", 0.04 + 0.37 * beam, 0.73);
    dot(x + 4 + px * 1.8, y - 6 + py * 0.8, 1.95, white, 0.34 + 0.39 * beam);
  }

  // Rain clings to the slanted glass. The direction reverses during the cue.

  for (let i = 0; i < 92; i++) {
    const [a, b, d, e, m] = dust[i];
    const q = wrap(b + rain * (0.031 + 0.08 * m * m));
    const y = 91 + q * 596,
      x = 590 + a * 430 - 63 * q + sx * m * 1.27;
    const outside = smooth(0, 1, ((x - 874) / 214) ** 2 + ((y - 378) / 154) ** 2 - 0.38);
    const f = sin(Math.PI * q) * outside * (0.24 + 0.39 * e + 0.22 * active);
    if (x < 516 || x > 1052 || y > 671) continue;
    line(x, y, x + 1.95 * d, y - 18 * d, 0.51 + d * 0.71, gold, 0.41 * f);
    c.globalAlpha = clamp(f);
    c.strokeStyle = "#ffd0a0";
    c.lineWidth = 0.87;
    c.beginPath();
    c.ellipse(x, y, 1.1 + m * 1.36, 1.65 + m * 2.13, 0.1, 0.27, Math.PI * 1.51);
    c.stroke();
    dot(x + 0.47, y - 1.52, 1 + e * 0.31, white, 0.74 * f);
    if (e > 0.79) halo(x, y, 9, flame, 0.34 * f);
  }

  // Folded planes of the paper birds are projected around a shared body axis.
  if (age < 3.2) {
    for (let i = 0; i < 3; i++) {
      const f = (age - 0.13 - 0.33 * i) / 2.1;
      if (f <= 0 || f >= 1) continue;
      const x = 1006 - 402 * f - 27 * i,
        y = 579 - 391 * f - 101 * sin(Math.PI * f) + 31 * i;
      const a = sin(Math.PI * f),
        span = 9 + 23 * f + 3 * i;
      const flap = 0.19 + 0.84 * sin(f * 15 + i * 0.7);
      const yaw = 0.23 + 0.42 * cos(f * 3.1);
      const coords = (x: number, y: number, z: number): [number, number] => [x / (1 + 0.28 * z), (y + 0.35 * z) / (1 + 0.28 * z)];
      c.save();
      c.translate(x, y);
      c.rotate(yaw);
      c.scale(span, span);
      c.globalCompositeOperation = "source-over";
      function fold(col: string, ...v: [number, number][]) {
        c.globalAlpha = clamp(a * 0.87);
        c.beginPath();
        for (const [x, y] of v) c.lineTo(x, y);
        c.closePath();
        c.fillStyle = col;
        c.fill();
        c.strokeStyle = "#ffeda9";
        c.lineWidth = 0.026;
        c.stroke();
      }
      fold("#ffd2a8", [-0.5, 0], coords(0.32, -flap, -0.78), [0.36, 0.06]);
      fold("#ed8568", [-1, -0.11], [-0.67, -0.29], [0.62, 0.13], [0.04, 0.19]);
      fold("#ffb079", [0.16, 0.14], [1.15, 0.03], [0.57, 0.29]);
      fold("#ffb890", [-0.36, 0.07], coords(0.53, -flap, 0.9), [0.5, 0.13]);
      c.restore();
      halo(x, y, 1.7 * span, flame, 0.23 * a);
    }
  }
  const bird = [[729, 491], [816, 438], [878, 397], [810, 304], [775, 267], [886, 315], [925, 339], [962, 417], [985, 382], [1019, 393]];
  comet(bird, (age - 0.26) * 0.605, 0.21, 3.4, "#ffdd92", 0.94);
  comet([[703, 359], [878, 397], [959, 419], [999, 377]], (age - 1.04) * 1.22, 0.33, 2.45, "#ffd5b0", 0.99);
  halo(874, 395, 142, "#ff9b4a", 0.08 + beam * 0.26 + speed * 0.04);

  for (const [x, y, n] of [[775, 268, 0.17], [879, 396, 0.32], [731, 489, 0.08], [1007, 386, 0.8], [1477, 459, 0.93], [1012, 586, 0.56], [827, 146, 0.75], [601, 444, 0.08]]) ray(x, y, 18, gold, peak(age - 0.46 - 1.56 * n, 0.23) * 0.97 + 0.29 * pow(abs(sin(t * 0.91 + n * 28)), 18), -0.38);

  for (let i = 0; i < 48; i++) {
    const [a, d,, e, m] = dust[100 + i];
    const lower = i % 2 === 1;
    const x = 595 + 405 * a,
      y = lower ? 531 + d * 96 : 36 + d * 86;
    dot(x, y, 1.5 * m + 0.6, gold, 0.58 * pow(abs(sin(t * 0.7 + 17 * e)), 4));
  }

  for (let i = 0; i < 11; i++) {
    const [a, d, b,, m] = dust[i];
    const q = wrap(a + wind * (0.049 + 0.025 * d));
    halo((1 - q) * 522, 229 + 326 * b + q * 34 + sy * m, 11 + 22 * m, flame, (0.085 + 0.07 * active) * sin(q * Math.PI), 0.65);
  }
}
