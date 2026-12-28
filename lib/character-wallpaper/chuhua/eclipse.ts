import { clamp, dust, flame, gold, peak, smooth, tau, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  cos,
  pow,
  sin,
  sqrt
} = Math;

export function drawEclipse(frame: ChuhuaFrame) {
  const { t, age, active, wind, px, py, sx, sy } = frame;
  const { c, comet, dot, halo, line, ray } = frame.brush;
  const b = 0.5 + 0.5 * sin(t * 1.76);
  const coreX = 944,
    coreY = 439;
  const surge = peak(age - 1.09, 0.57);
  halo(942, 520, 35, flame, 0.18 + 0.12 * b + 0.6 * peak(age - 0.24, 0.24));
  halo(931, 359, 134, "#ff9448", 0.09 + 0.18 * surge + 0.04 * b, 0.57);
  halo(914, 467, 154, "#ff9e70", 0.05 + 0.11 * surge, 0.4);

  for (const [x, y] of [[1226, 313], [1416, 271]]) {
    halo(x, y, 29, "#bd6dff", 0.08 + 0.05 * b + 0.26 * peak(age - 1.82, 0.46));
    c.globalAlpha = 0.28 + 0.54 * peak(age - 1.82, 0.46);
    c.strokeStyle = "#ffbf80";
    c.lineWidth = 1.55;
    c.beginPath();
    c.arc(x, y - 3, 9.1, 0.12, 3.04);
    c.stroke();
    dot(x - 4 + px * 2.3, y - 5 + py, 1.45, white, 0.4 + 0.3 * surge);
  }

  // Elliptical paths are projected along the tilt of the painted accretion disc.

  // The rear half passes behind the event horizon and becomes the lensing arc.
  c.save();
  c.translate(coreX, coreY);
  c.rotate(-0.246);

  for (let i = 0; i < 113; i++) {
    const [a, e, z, d, m] = dust[i];
    const r = 69 + 85 * a * a + 10 * d,
      ph = e * tau + wind * (0.45 + 0.45 * z) * pow(116 / r, 1.5);
    const x = r * cos(ph),
      y = (0.037 + 0.022 * m) * r * sin(ph) + (d - 0.5) * 6;
    if (sin(ph) < 0 && x * x + y * y < 4100) continue;
    const f = (0.27 + active * 0.49 + 0.12 * b) * (0.34 + m * 0.66);
    line(x, y, x - sin(ph) * (3 + 7 * m), y + 0.19 * cos(ph), 0.85 + z * 1.33, white, f);
    if (m > 0.9) halo(x, y, 12, flame, f);
  }

  for (let i = 0; i < 34; i++) {
    const [a, d, m, z] = dust[i + 11];
    const f = wrap(a + 0.07 * wind * (1 + m));
    const r = 185 - f * 92;
    const phi = 5 * f + 4 * d;
    const x = r * cos(phi),
      y = r * 0.158 * sin(phi) + 23 * (z - 0.5);
    if (x * x + y * y < 3900) continue;
    halo(x, y, 5 + m * 3, flame, 0.56 * sin(f * Math.PI));
    dot(x, y, 0.81 + m * 0.68, gold, 0.76 * sin(f * Math.PI));
  }
  c.restore();
  if (age < 3.15) {
    c.save();
    c.translate(coreX, coreY);
    c.rotate(-0.238);
    for (let i = 0; i < 99; i++) {
      const [a, d, b, e, m] = dust[i],
        f = clamp((age - 0.08 - 1.04 * b) / 1.68);
      if (f <= 0 || f >= 1) continue;
      const rad = 72 + (1 - pow(f, 0.59)) * (69 + 286 * m);
      const phase = a * tau + f * f * 6.55;
      const yScale = 0.36 - e * 0.17;
      const x = rad * cos(phase),
        y = rad * sin(phase) * yScale;
      if (x * x + y * y < 4096 || x > 163) continue;
      const opacity = 0.81 * sin(Math.PI * f);
      const len = (0.85 + 8 * f * f) * (0.42 + d);
      halo(x, y, 7 + 8 * b, flame, opacity * 0.59);
      line(x, y, x + sin(phase) * len, y - cos(phase) * yScale * len, 0.6 + 1.6 * e, gold, opacity);
    }
    c.restore();
    halo(1070, 405, 102, flame, 0.43 * surge, 0.46);
    halo(1307, 487, 71, "#ff8859", 0.25 * peak(age - 1.72, 0.4), 0.87);
  }
  const ring = [[790, 469], [834, 451], [863, 423], [877, 390], [895, 368], [923, 355], [950, 354], [982, 365], [1004, 385], [1026, 399], [1053, 401], [1093, 394]];
  comet(ring, wrap(wind * 0.21) * 1.35, 0.29, 1.8, gold, 0.74);
  comet(ring, (age - 0.2) * 1.01, 0.51, 4, gold, 0.96);
  const u = clamp((age - 0.94) / 1.07);
  if (u > 0 && u < 1) {
    c.save();
    c.translate(coreX, coreY);
    c.rotate(-0.24);
    for (let j = 0; j < 2; j++) {
      const rad = 68 + (162 - j * 41) * sqrt(u);
      c.lineWidth = 0.6 + j * 0.36;
      c.globalAlpha = 0.84 * sin(Math.PI * u) * (1 - j * 0.24);
      c.strokeStyle = j === 1 ? white : flame;
      c.beginPath();
      c.ellipse(0, 0, rad, rad * 0.22, 0, Math.PI * 0.87, Math.PI * 1.26, false);
      c.stroke();
    }
    c.restore();
  }

  for (const [x, y, i] of [[694, 563, 8], [752, 413, 2], [1095, 708, 4], [1587, 304, 9], [982, 659, 1], [841, 730, 3]]) ray(x, y, 10 + 15 * surge, gold, 0.54 * pow(abs(sin(0.83 * t + i * 6.7)), 12) + 0.62 * surge, -0.45);

  for (let i = 0; i < 48; i++) {
    const [a, d, m, z] = dust[i];
    const x = 910 * a + sx * m,
      y = 840 * d + sy * m;
    dot(x, y, 0.35 + m * 0.9, "#edcfff", (0.18 + 0.45 * pow(abs(sin(t * 0.62 + z * 28)), 5)) * smooth(180, 430, x));
  }
}
