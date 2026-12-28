import { clamp, dust, gold, ice, pathPoint, peak, tau, teal, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  cos,
  max,
  min,
  pow,
  sin,
  sqrt
} = Math;

export function drawWhale(frame: ChuhuaFrame) {
  const { t, age, active, speed, wind, sx } = frame;
  const { c, comet, dot, halo, line, ray } = frame.brush;
  const wave = sin(2 * t) * 0.5 + 0.5;
  const stars = [[935, 567], [868, 604], [812, 647], [752, 679], [674, 650], [629, 650], [563, 608], [529, 537]];
  const cue = age * 0.71 - 0.39;

  // A specular drop follows the painted tear before detaching under gravity.
  const slip = age < 3.3 ? age / 0.63 : wrap((t - 1) / 10) * 9;
  if (slip < 1.14) {
    const p = clamp(slip),
      f = sin(Math.PI * clamp(slip / 1.14));
    const x = 1097 + 25 * p + 3 * sin(p * 5),
      y = 310 + 118 * p * p + 16 * p;
    halo(x, y, 32, ice, 0.48 * f);
    dot(x, y, 3.4, white, f);
    ray(x, y, 12 * f, ice, f, 0.23);
    line(x, y, x - 1, y - 10, 1.2, ice, f * 0.7);
  }
  halo(1087, 294, 17, teal, 0.13 + 0.1 * wave + active * 0.14);
  ray(1424, 354, 11, ice, 0.7 * pow(wave, 6) + 0.62 * peak(age - 0.6, 0.3), 0.45);
  const surge = peak(age - 0.8, 0.28);
  halo(1051, 500, 100, ice, 0.08 + 0.28 * surge + 0.07 * speed);
  halo(782, 598, 239, "#48adff", 0.05 + 0.05 * wave + 0.21 * active, 0.51);

  for (let i = 0; i < stars.length; i++) {
    const [x, y] = stars[i],
      q = i / (stars.length - 1);
    const a = peak(cue - q, 0.19);
    ray(x, y, 9 + 19 * a + 3 * sin(t * 1.6 + i), gold, 0.2 + 0.24 * sin(t * 1.8 + i) + a, t * 0.17 + i);
    if (i > 0) line(stars[i - 1][0], stars[i - 1][1], x, y, 1.6, gold, 0.66 * a + 0.16 * active);
  }
  comet(stars, cue, 0.29, 3.4, "#ffe9a5", 0.95);
  comet([[1064, 490], [993, 512], [916, 544], [808, 584], [713, 614], [598, 604], [542, 554], [517, 491], [445, 445], [411, 380]], cue * 1.12 - 0.12, 0.27, 2.2, ice, 0.85);

  for (let i = 0; i < 73; i++) {
    const [a, b, d, e, m] = dust[i];
    const z = wrap(b + wind * (0.016 + 0.016 * e)),
      y = (i < 49 ? 804 : 920) - z * (i < 49 ? 435 : 870);
    const x = (i < 49 ? 406 + 620 * a : 1440 + 236 * a) + 13 * sin(z * 11 + e * 6) + sx * m;
    const f = sin(z * Math.PI) * (0.28 + 0.38 * pow(sin(t + e * 14), 4) + active * 0.24);
    const r = 0.48 + 2.1 * d * d;
    if (d > 0.78) {
      c.globalAlpha = clamp(0.47 * f);
      c.strokeStyle = "#a2eaff";
      c.lineWidth = 0.8;
      c.beginPath();
      c.arc(x, y, r * 2, 0, tau);
      c.stroke();
      dot(x - r * 0.67, y - r, 0.95, white, f);
    }
    halo(x, y, 6 * r, ice, 0.4 * f);
    dot(x, y, r * 0.62, white, f);
  }

  // A current rises from the water in an arc and turns to stardust around the fluke.
  if (age < 3.22) {
    const stream = [[1037, 492], [1003, 543], [935, 597], [827, 655], [713, 686], [624, 661], [552, 587], [521, 502], [465, 443], [418, 391]];
    for (let i = 0; i < 118; i++) {
      const [a, b, d, e, l] = dust[i],
        u = (age - 0.49 - 0.79 * b) * 0.72;
      if (u <= 0 || u > 1.2) continue;
      const [x, y] = pathPoint(stream, u);
      const exit = max(0, u - 0.84),
        width = sin(Math.PI * min(1, u)) * 0.7 + exit * 3.8;
      const xx = x + width * 35 * sin(8.9 * u + e * tau) - exit * 171;
      const yy = y + width * (15 + 27 * d) * cos(9 * u + e * tau) - exit * 145;
      const f = sin(Math.PI * u / 1.2) * (0.28 + 0.72 * a);
      halo(xx, yy, 9 + 6 * d, i % 5 === 0 ? gold : ice, 0.68 * f);
      dot(xx, yy, 0.6 + 1.6 * l, white, f);
    }
    const arrival = peak(age - 1.87, 0.29);
    halo(508, 482, 149, "#52c9ff", 0.36 * arrival);
    ray(528, 513, 29, ice, 0.77 * arrival, 0.37);
  }

  // Separate concentric wavefronts travel at different radii in perspective.

  for (let n = 0; n < 3; n++) {
    const q = (age - 1.45 - n * 0.25) / 1.7;
    if (q > 0 && q < 1) {
      c.strokeStyle = ice;
      c.lineWidth = 1.8 * (1 - q) + 0.6;
      c.globalAlpha = 0.8 * sin(Math.PI * q);
      c.beginPath();
      c.ellipse(759, 845, 316 * sqrt(q), 32 * sqrt(q), 0, 0, tau);
      c.stroke();
    }
  }

  for (let i = 0; i < 54; i++) {
    const [a, b, d, e] = dust[90 + i];
    const x = 310 + a * 890 + sin(t * 1.4 + e * 13) * 13,
      y = 819 + 106 * b + 2.2 * sin(t * 1.6 + e * 23);
    halo(x, y, 7 + d * 61, i % 5 === 0 ? gold : ice, (0.26 + 0.28 * active) * pow(abs(sin(t * 1.5 + a * 45)), 4), 0.055);
  }
}
