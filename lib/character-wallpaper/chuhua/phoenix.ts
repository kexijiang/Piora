import { dust, flame, gold, pathPoint, peak, smooth, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  cos,
  pow,
  sin
} = Math;

export function drawPhoenix(frame: ChuhuaFrame) {
  const { t, age, active, speed, wind, sx, sy } = frame;
  const { comet, dot, halo, line, petal, ray } = frame.brush;
  const bird = peak(age - 0.87, 0.35),
    echo = peak(age - 1.47, 0.45),
    breath = sin(t * 1.8) * 0.5 + 0.5;
  halo(1501, 119, 59, flame, 0.15 + 0.10 * breath + 0.64 * bird + 0.09 * speed);
  halo(1500, 120, 17, gold, 0.14 + 0.47 * bird);
  ray(1500, 120, 38, flame, 0.78 * bird, -0.75);
  halo(1445, 97, 167, flame, 0.21 * bird);
  const eyes = [[1123, 272], [1280, 256]];

  for (const [x, y] of eyes) {
    halo(x, y, 22, flame, 0.078 + 0.058 * breath + 0.5 * echo + 0.055 * speed, 0.56);
    ray(x + 2, y - 2, 7, gold, echo * 0.83);
  }

  // The impulse travels up individual strands of the lifted curtain.

  for (const [j, p] of [[[1593, 0], [1520, 815]], [[1649, 3], [1548, 813]], [[1670, 112], [1570, 865]]].entries()) {
    const v = wrap(t * 0.093 + j * 0.24);
    for (let i = 0; i < 31; i++) {
      const u = i / 31,
        [x, y] = pathPoint(p, u);
      const a = peak(u - (0.8 - 0.91 * age + j * 0.092), 0.084) + peak(u - v, 0.055) * 0.23;
      halo(x, y, 24, gold, a * 0.65);
      dot(x, y, 2.9, white, a * 0.85);
    }
  }
  if (age < 3.27) {
    // Distinct wing barbs light up in order along the crown.
    for (let i = 0; i < 7; i++) {
      const a = age - 1.12 - 0.076 * i;
      const tip = [566 + 37 * i, 134 + 22 * sin(i * 0.94) + 10 * i];
      const feather = [[935, 147], [864, 175 + i * 2], [782 + i * 8, 198 + i * 5], [(tip[0] + 814) * 0.5, 186 + i * 9], tip];
      comet(feather, a * 1.41, 0.44, 2.7, gold, 0.84);
    }
    for (let i = 0; i < 68; i++) {
      const [a, b, d, e, m] = dust[i];
      const u = (age - 1.18 - b * 0.76) / 1.35;
      if (u <= 0 || u >= 1) continue;
      const x = 889 + 58 * a - (178 + 322 * d) * u + sin(u * 6 + e * 4) * u * 46;
      const y = 155 + 54 * b - (273 * a - 86) * u + 161 * u * u + 16 * sin(m * 9 + u * 6);
      const f = sin(Math.PI * u);
      halo(x, y, 5 + 18 * a, flame, f * 0.61);
      line(x, y, x + 2 + 6 * d, y - 3 * u, 1.1 + 1.4 * e, gold, f);
    }
    halo(938, 140, 139, flame, 0.49 * peak(age - 1.44, 0.27));
    halo(1320, 288, 49, flame, 0.54 * peak(age - 1.09, 0.34));
  }
  const arc = [[1558, 481], [1585, 272], [1608, 115], [1500, 120], [1430, 84], [1388, 23], [1259, 0], [1061, 60], [924, 143], [781, 196], [621, 198]];
  comet(arc, age * 0.58 - 0.28, 0.19, 2.1, gold, 0.53);
  ray(938, 135, 26, gold, 0.50 * pow(breath, 8) + 0.96 * peak(age - 1.75, 0.23), 0.31);

  for (const [x, y, n] of [[736, 457, 0], [788, 364, 1], [1064, 602, 3], [1373, 523, 4], [1320, 289, 6], [834, 178, 5], [951, 754, 7]]) {
    ray(x, y, 12 + 4 * sin(n + t), gold, 0.65 * pow(abs(sin(t * 0.58 + n * 2.89)), 14) + 0.52 * echo, 0.33 + n);
  }

  for (const [x, y] of [[74, 663], [229, 753], [427, 769]]) halo(x, y, 75, flame, 0.09 + 0.033 * sin(x + wind * 6) + 0.03 * sin(y + wind * 4) + active * 0.07);

  for (let i = 0; i < 92; i++) {
    const [a, b, d, e, m] = dust[i],
      q = wrap(b + wind * (0.033 + 0.07 * d));
    const x = 180 + 1520 * a + sin(q * 8 + e * 5) * (24 + 79 * e) + sx * m + q * 66;
    const y = 940 - q * (930 + sy * m);
    const fade = 1 - smooth(0, 1, 1.23 - ((x - 1207) / 286) ** 2 - ((y - 363) / 259) ** 2);
    const f = sin(q * Math.PI) * (0.27 + 0.35 * pow(abs(sin(t * 1.6 + e * 20)), 3) + 0.33 * active) * fade;
    halo(x, y, 7 + 14 * m, flame, 0.42 * f);
    line(x, y, x + 1 + cos(q * 8 + e * 5) * 2, y - 1 - d * 3, 0.6 + 1.7 * m, gold, f);
    if (i < 8) petal(x, y, 6 + 9 * m, wind * 0.94 + e * 19, wind + 8 * a, "#ef5823", 0.79 * f);
  }
}
