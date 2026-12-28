import { dust, ice, pathPoint, peak, smooth, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  pow,
  sin
} = Math;

export function drawSword(frame: ChuhuaFrame) {
  const { t, age, flurry, sx, sy } = frame;
  const { comet, halo, line, petal, ray } = frame.brush;
  const pause = 1 - smooth(0.55, 0.93, age);
  const slash = (age - 0.48) * 1.75;
  const edge = [[1221, 736], [960, 754], [671, 782], [386, 819], [150, 855], [0, 888]];
  const glint = wrap(t * 0.098) * 1.32;
  comet(edge, glint, 0.24, 1.86, "#e1f6ff", 0.51);
  const [lx, ly] = pathPoint(edge, glint);
  ray(lx, ly, 22, white, 0.49 * envelope(glint), -0.11);
  function envelope(q: number) {
    return smooth(0, 0.1, q) * (1 - smooth(0.79, 0.99, q));
  }
  comet(edge, slash, 0.49, 6.8, ice, 1);
  comet([[1218, 750], [931, 778], [520, 825], [200, 881], [-12, 920]], slash - 0.04, 0.36, 5.4, white, 0.89);
  const [tx, ty] = pathPoint(edge, slash);
  ray(tx, ty, 73, "#bcf1ff", envelope(slash), -0.13);
  halo(tx, ty, 291, ice, 0.72 * envelope(slash), 0.44);
  halo(1227, 733, 82, ice, 0.65 * peak(age - 0.47, 0.18));
  const glow = peak(age - 0.39, 0.34);
  halo(1151, 344, 18, ice, 0.41 * glow, 0.61);
  halo(1250, 340, 18, ice, 0.41 * glow, 0.61);

  for (let i = 0; i < dust.length; i++) {
    const [a, b, d, e, m] = dust[i];
    const z = 0.2 + m * m * 1.3,
      q = wrap(a + flurry * (0.024 + 0.08 * z)),
      x = 1790 - 2010 * q + sx * z;
    const y = wrap(b + 0.12 * sin(q * 4.5 + e * 7) + q * 0.43) * 1050 + sy * z - 64;
    const eyeMask = smooth(0, 1, ((x - 1200) / 188) ** 2 + ((y - 353) / 185) ** 2 - 0.27);
    const f = (0.16 + e * 0.47) * eyeMask * sin(Math.PI * q);
    const len = (2 + z * 8) * (1 - pause * 0.92);
    line(x, y, x + len, y - len * 0.42, 0.6 + 1.6 * z, "#f6fcff", f);
    if (d > 0.72) halo(x, y, 6.7 * z, ice, 0.34 * f);
    if (d < 0.098) petal(x, y, 6 + 9 * z, flurry * 1.3 + e * 11, flurry * 1.45 + a * 9, "#c62138", f * 1.75);
  }
  if (age < 3.1) {
    const arc = [[1370, 762], [1184, 768], [933, 797], [719, 825], [491, 836], [317, 818], [156, 790], [44, 758], [-28, 695]];
    comet(arc, (age - 0.6) * 1.29, 0.43, 6.7, ice, 1);
    for (let j = 0; j < 5; j++) {
      const f = (age - 0.75 - 0.087 * j) * 0.764;
      if (f <= 0 || f > 1) continue;
      const y = 323 - 61 * j;
      comet([[1016, 325], [942, 236], [844, 149], [717, 93], [504, y - 211], [341, y - 196]], f, 0.35, 1.25 + j * 0.28, ice, 0.67 * sin(Math.PI * f));
    }
    for (let i = 0; i < 12; i++) {
      const [a, b, d, e, m] = dust[i + 22],
        q = (age - 0.68 - 0.36 * b) / 1.86;
      if (q <= 0 || q >= 1) continue;
      const x = 1510 - 1024 * q - 111 * d,
        y = 745 + sin(q * 6 + d * 8) * 74 - 368 * a * q;
      petal(x, y, 0.5 + sin(q * Math.PI) * (9 + 18 * e), q * 5.3 + m * 9, q * 8 + a * 5, "#be2c45", sin(Math.PI * q) * 0.88);
    }
  }

  for (let i = 0; i < 55; i++) {
    const [a, b, d, e] = dust[i],
      u = (age - 0.55 - a * 0.42) / 1.2;
    if (u > 0 && u < 1) {
      const x = 1215 - 1190 * a - 318 * u * (0.4 + b),
        y = 730 + 158 * a - 307 * d * u + 287 * u * u;
      line(x, y, x + 8 * e, y + 6 * d - 10 * u, 1 + 1.3 * e, white, 0.84 * sin(u * Math.PI));
    }
  }

  for (const [x, y, i] of [[1188, 64, 0], [1317, 716, 3], [1107, 395, 1], [1186, 613, 5], [1257, 69, 7]]) ray(x, y, 11, white, 0.51 * pow(abs(sin(t + i)), 17) + 0.3 * glow, 0.37 + i);
}
