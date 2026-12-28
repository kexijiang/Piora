import { clamp, dust, gold, peak, smooth, teal, white, wrap, type ChuhuaFrame } from "./drawing";

const {
  abs,
  max,
  pow,
  sin
} = Math;

export function drawSpring(frame: ChuhuaFrame) {
  const { age, wind, sx, sy } = frame;
  const { c, comet, dot, halo, petal, ray } = frame.brush;
  const water = [[1075, 619], [1067, 591], [1042, 558], [1012, 544], [971, 547], [931, 566], [870, 549], [824, 533], [788, 505], [754, 477], [722, 444], [680, 385], [643, 350]];
  const wingA = [[703, 385], [746, 352], [783, 323], [832, 284], [853, 248]];
  const wingB = [[703, 399], [637, 439], [570, 450], [520, 427], [484, 395]];
  const burst = peak(age - 1.39, 0.52);
  halo(714, 394, 138, "#b4ffda", 0.07 + 0.25 * burst);
  halo(1058, 572, 123, teal, 0.12 * peak(age - 0.4, 0.41));
  comet(water, wrap(wind * 0.16) * 1.31, 0.25, 1.72, "#c0fff0", 0.67);
  comet(water, age * 0.96, 0.31, 5, "#a6ffec", 0.93);

  for (const p of [wingA, wingB]) {
    comet(p, (age - 1.01) * 1.96, 0.52, 4.2, gold, 1);
    comet(p, (age - 1.23) * 2.22, 0.39, 2.4, white, 0.89);
  }

  for (let i = 0; i < 43; i++) {
    const [a, b, d,, m] = dust[i];
    const q = (age - 0.95 - 0.52 * b) / 1.27;
    if (q > 0 && q < 1) {
      const x = 715 + q * (a - 0.67) * 536,
        y = 382 - (48 + d * 290) * q + 208 * q * q;
      const f = sin(q * Math.PI);
      c.globalCompositeOperation = "source-over";
      dot(x, y, 0.8 + 2.69 * m, i % 3 === 0 ? "#1f9587" : "#c2902f", 0.72 * f);
      c.globalCompositeOperation = "screen";
      halo(x, y, 10, gold, 0.34 * f);
    }
  }
  if (age < 3.4) {
    const sweep = clamp((age - 0.4) / 2.36);
    for (let i = 0; i < 3; i++) {
      const a = sweep * 2.68 - i * 0.16;
      if (a <= 0) continue;
      c.save();
      c.translate(1045, 751);
      c.rotate(-0.32);
      c.globalCompositeOperation = "screen";
      c.globalAlpha = sin(sweep * Math.PI) * 0.91;
      c.strokeStyle = "#ffdb84";
      c.lineWidth = i ? 1.6 : 4.8;
      c.beginPath();
      c.ellipse(0, 0, 271 + 5 * i, 267 + 6 * i, 0, 5.68 - a, 5.68 - max(0, a - 0.42));
      c.stroke();
      c.restore();
    }
    for (let i = 0; i < 19; i++) {
      const [a, b, d, e, m] = dust[i + 126],
        u = (age - 0.41 - 0.68 * a) / 2.18;
      if (u <= 0 || u >= 1) continue;
      const x = 951 + 101 * d - (307 + 339 * e) * u;
      const y = 617 - 189 * u - 232 * sin(Math.PI * u * 0.94) + sin(6 * u + m * 11) * 64 * u;
      const f = sin(Math.PI * u);
      petal(x, y, (4 + d * 14) * f, 3 * u + 2 * b, 7 * u + m * 6, i % 3 ? "#37ab9f" : "#eda261", f * 0.71);
    }
    for (let j = 0; j < 8; j++) {
      const x = 750 + j * 14,
        y = 284 - 48 * sin(j * 0.46);
      comet([[713, 380], [732, 350], [751 + 7 * j, 311], [x, y]], (age - 1 - j * 0.04) * 1.72, 0.55, 1.7, "#ffe788", 0.92);
    }
  }

  for (let j = 0; j < 14; j++) {
    const [a, d, m, z, f] = dust[65 + j];
    const q = wrap(z + wind * (0.03 + 0.029 * m));
    const x = 272 + a * 1456 + 66 * sin(8 * q + 8 * z) + sx * f + 85 * q;
    const y = -77 + 1112 * q + sy;
    const cover = smooth(0.3, 1, ((x - 1110) / 252) ** 2 + ((y - 379) / 200) ** 2);
    petal(x, y, 7 + 11 * d, wind * 0.79 + z * 27, wind + a * 11, j % 3 ? "#f5b2af" : "#fff9f0", sin(q * Math.PI) * 0.78 * cover);
  }

  for (const [x, y, n] of [[1358, 389, 0], [1344, 336, 1], [1097, 367, 2], [770, 332, 3], [713, 398, 4], [839, 243, 5], [1403, 62, 6], [924, 566, 7], [571, 439, 8], [982, 670, 9], [643, 344, 10]]) ray(x, y, 13 + 8 * burst, gold, 0.77 * pow(abs(sin(n * 7.4 + wind * 0.61)), 16) + 0.46 * burst, 0.6 + n);
}
