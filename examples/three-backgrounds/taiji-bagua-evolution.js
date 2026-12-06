// @title 周易 · 太极生两仪
// @description 太极分两仪，逐爻生四象与八卦，上下卦相叠成周易六十四卦。双主题。

// The branching and pairing are inspired by Jan's “易经·六十四卦结构动画”.
// https://github.com/jianxinss/iching-64-motion
const BOARD = 640;
const MID = BOARD / 2;
const POINTS = 20480;
const OPEN_RADIUS = 165;
const TAU = Math.PI * 2;
const TILT = Math.PI / 10;

// Each child retains the lower lines of its parent and adds one line above them.
// The first line occupies bit zero. Branch toward yang first, then yin.
const NAMES = [["阳", "阴"], ["太阳", "少阴", "少阳", "太阴"], ["乾", "兑", "离", "震", "巽", "坎", "艮", "坤"]];
const LEVELS = NAMES.map((names, depth) => names.map((name, index) => {
  let lines = 0;
  for (let line = 0; line <= depth; line++) {
    lines |= (1 - ((index >> (depth - line)) & 1)) << line;
  }
  return { name, lines };
}));
const TRIGRAMS = LEVELS[2];

// Received Zhouyi order. The matrix itself follows the branching order on both axes.
const HEXAGRAMS = [
  [63, "乾"], [0, "坤"], [17, "屯"], [34, "蒙"], [23, "需"], [58, "讼"], [2, "师"], [16, "比"],
  [55, "小畜"], [59, "履"], [7, "泰"], [56, "否"], [61, "同人"], [47, "大有"], [4, "谦"], [8, "豫"],
  [25, "随"], [38, "蛊"], [3, "临"], [48, "观"], [41, "噬嗑"], [37, "贲"], [32, "剥"], [1, "复"],
  [57, "无妄"], [39, "大畜"], [33, "颐"], [30, "大过"], [18, "坎"], [45, "离"], [28, "咸"], [14, "恒"],
  [60, "遁"], [15, "大壮"], [40, "晋"], [5, "明夷"], [53, "家人"], [43, "睽"], [20, "蹇"], [10, "解"],
  [35, "损"], [49, "益"], [31, "夬"], [62, "姤"], [24, "萃"], [6, "升"], [26, "困"], [22, "井"],
  [29, "革"], [46, "鼎"], [9, "震"], [36, "艮"], [52, "渐"], [11, "归妹"], [13, "丰"], [44, "旅"],
  [54, "巽"], [27, "兑"], [50, "涣"], [19, "节"], [51, "中孚"], [12, "小过"], [21, "既济"], [42, "未济"],
];
// The source bits use an actual stack, lower trigram | (upper trigram << 3).
const HEXAGRAM_NAME = Object.fromEntries(HEXAGRAMS);
const EXAMPLE_ROW = 2; // 离, lower trigram
const EXAMPLE_COL = 5; // 坎, upper trigram
const ROLE_UP = "上卦";
const ROLE_DOWN = "下卦";
const splitTimes = [[4.3, 7.6], [10.4, 13.9], [16.8, 20.5]];
const PAIR_OPEN = 23.5;
const MERGE_START = 28.5;
const MERGE_DONE = 32.4;
const GRID_START = 35.8;
const GRID_AXIS_DONE = 39.0;
const GRID_DONE = 45.1;
const RETURN = 53.0;
const CYCLE = 57.5;
const TITLES = [
  ["太极", ""],
  ["太极生两仪", "阳为实爻　阴为断爻"],
  ["两仪生四象", "保留下爻　上添一爻"],
  ["四象生八卦", "保留下两爻　上添一爻"],
  ["八卦相叠", "三爻为一卦　上下合为六爻"],
  ["周易六十四卦", "上卦在列　下卦在行"],
];
const CHAPTER_STARTS = [...splitTimes.map(([start]) => start), PAIR_OPEN, GRID_START, RETURN + 1.2];

// y / width / line spacing / weight / label size by generation and active stage.
const TREE = [
  [[342, OPEN_RADIUS]],
  [[218, 49], [421, 86, 21, 6.2, 25]],
  [[177, 34], [300, 59, 16, 4.6, 19], [477, 73, 17, 5.4, 22]],
  [[153, 26], [253, 48, 13, 4.0, 17], [373, 51, 14, 4.1, 18], [528, 51, 14, 4.8, 21]],
];
const GRID = { x: 125, y: 224, column: 64, row: 49, heading: 156, label: 57 };
const ROWS = { x: 112, step: 64, upper: 168, lower: 274, stackY: 445 };
const gridX = (index) => GRID.x + index * GRID.column;
const gridY = (index) => GRID.y + index * GRID.row;
const rowX = (index) => ROWS.x + index * ROWS.step;
const treeX = (level, index) => 29 + 582 * (index + 0.5) / (1 << level);
const clamp = (value) => Math.max(0, Math.min(1, value));
const mix = (a, b, t) => a + (b - a) * t;
function ease(a, b, value) {
  const t = clamp((value - a) / (b - a));
  return t * t * (3 - 2 * t);
}
function curveY(t) {
  return t + 0.11 * Math.sin(TAU * t);
}

function makePalette(isDark) {
  const colors = isDark ? {
    text: 0xf1e2c7, sub: 0xb8b3a9, yang: 0xdfb97e, yin: 0xb1cbdc,
    rule: 0x8e8272, light: 0xe8c18c, detail: 0xe3b77e, focus: 0xc39764,
  } : {
    text: 0x302b29, sub: 0x61584f, yang: 0x77512d, yin: 0x33444e,
    rule: 0x8d765c, light: 0x966d43, detail: 0x873e2f, focus: 0x9d614e,
  };
  return Object.fromEntries(Object.entries(colors).map(([key, rgb]) => [
    key, [rgb >> 16, (rgb >> 8) & 255, rgb & 255].map((channel) => channel / 255),
  ]));
}

// The same instanced program draws type, yao, rules, and fine branching curves.
function createEngraving(THREE, common) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex([0, 2, 1, 2, 3, 1]);
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0,
  ], 3));
  const batchSize = 1600;
  const attrs = {};
  for (const [name, size] of [["aBox", 4], ["aPaint", 4], ["aAtlas", 4], ["aAngle", 1]]) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(batchSize * size), size);
    geometry.setAttribute(name, attr.setUsage(THREE.DynamicDrawUsage));
    attrs[name] = attr;
  }
  const material = new THREE.ShaderMaterial({
    uniforms: { ...common, uLetters: { value: makeCaptionAtlas(THREE) } },
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      uniform vec2 uScreen;
      uniform vec3 uBoard;
      attribute vec4 aBox, aPaint, aAtlas;
      attribute float aAngle;
      varying vec4 vPaint, vAtlas;
      varying vec2 vLocal, vHalf, vCorner;

      void main() {
        vPaint = aPaint;
        vAtlas = aAtlas;
        vHalf = aBox.zw;
        vCorner = position.xy;
        vLocal = position.xy * (vHalf + (aAtlas.z > 0.0 ? 0.0 : 1.5 / uBoard.z));
        mat2 rotation = mat2(cos(aAngle), sin(aAngle), -sin(aAngle), cos(aAngle));
        vec2 screen = uBoard.xy + uBoard.z * (aBox.xy + rotation * vLocal);
        gl_Position = vec4(screen / uScreen * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uLetters;
      varying vec4 vPaint, vAtlas;
      varying vec2 vLocal, vHalf, vCorner;

      void main() {
        float mask;
        if (vAtlas.z > 0.0) {
          mask = texture2D(uLetters, vAtlas.xy + (vCorner * 0.5 + 0.5) * vAtlas.zw).r;
        } else {
          vec2 edge = abs(vLocal) - vHalf;
          vec2 aa = 0.62 * (abs(dFdx(vLocal)) + abs(dFdy(vLocal)));
          vec2 coverage = 1.0 - smoothstep(-aa, aa, edge);
          mask = coverage.x * coverage.y;
        }
        gl_FragColor = vec4(vPaint.rgb, mask * vPaint.a);
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  let count = 0;

  function stamp(x, y, width, height, color, opacity, angle = 0, glyph = -1) {
    if (opacity < 0.004 || count >= batchSize) return;
    attrs.aBox.setXYZW(count, x, y, width / 2, height / 2);
    attrs.aPaint.setXYZW(count, color[0], color[1], color[2], opacity);
    attrs.aAngle.setX(count, angle);
    const inset = 0.5 / ATLAS_CELL;
    if (glyph >= 0) {
      attrs.aAtlas.setXYZW(count,
        (glyph % ATLAS_COLS + inset) / ATLAS_COLS,
        (Math.floor(glyph / ATLAS_COLS) + inset) / ATLAS_ROWS,
        (1 - 2 * inset) / ATLAS_COLS, (1 - 2 * inset) / ATLAS_ROWS);
    } else {
      attrs.aAtlas.setXYZW(count, 0, 0, 0, 0);
    }
    count++;
  }

  function segment(ax, ay, bx, by, thickness, color, opacity) {
    const x = bx - ax;
    const y = by - ay;
    stamp((ax + bx) / 2, (ay + by) / 2, Math.hypot(x, y) + 0.30, thickness, color, opacity, Math.atan2(y, x));
  }

  function text(value, x, y, size, color, opacity, tracking = 0) {
    if (opacity < 0.004) return;
    const spacing = size * 0.87 + tracking;
    const first = x - (value.length - 1) * spacing / 2;
    for (let i = 0; i < value.length; i++) {
      const glyph = ATLAS_CHARS.indexOf(value[i]);
      if (glyph >= 0) stamp(first + i * spacing, y, size, size, color, opacity, 0, glyph);
    }
  }

  return {
    mesh, stamp, segment, text,
    begin() { count = 0; },
    end() {
      geometry.instanceCount = count;
      for (const attribute of Object.values(attrs)) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    },
  };
}

// Shared by the wash and its particles so the moving filaments stay in their fish.
const DISC_FIELD = /* glsl */ `
  uniform vec4 uDisc;
  uniform vec3 uTilt, uBrush;
  uniform float uFlow, uEnergy, uPulse;

  vec2 rotate(vec2 p, float angle) {
    float s = sin(angle), c = cos(angle);
    return mat2(c, s, -s, c) * p;
  }
  float boundary(vec2 p) {
    float y = min(abs(p.y), 1.0);
    float s = -sign(p.y) * sqrt(y * (1.0 - y));
    return s - p.x;
  }
  vec2 brush(vec2 p) {
    vec2 delta = p - uBrush.xy;
    float strength = max(0.0, 1.0 - 3.3 * dot(delta, delta));
    return vec2(-delta.y, delta.x) * (uBrush.z * strength * strength * 0.086);
  }
  float filament(float r, float a) {
    return 159.0 * r * (1.0 + 0.15 * cos(2.0 * a - 2.5 * r))
      + 3.0 * a + 2.1 * sin(a + 5.2 * r) - uFlow * 0.85;
  }
`;

const BACKDROP_VERTEX = /* glsl */ `
  varying vec2 vPlane;
  void main() {
    vPlane = vec2(uv.x, 1.0 - uv.y);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BACKDROP_FRAGMENT = DISC_FIELD + /* glsl */ `
  uniform vec2 uScreen;
  uniform vec3 uBoard;
  uniform float uHalo;
  varying vec2 vPlane;

  float grain(vec2 p) {
    p = fract(p * vec2(0.1031, 0.11369));
    p += dot(p, p.yx + 19.19);
    return fract((p.x + p.y) * p.x);
  }
  void main() {
    vec2 board = (vPlane * uScreen - uBoard.xy) / uBoard.z;
    vec2 halo = (board - vec2(320.0, 323.0)) / vec2(355.0, 415.0);
    float relief = 1.0 - smoothstep(0.04, 1.9, dot(halo, halo));
    float grainFine = grain(gl_FragCoord.xy) - 0.5;
  #ifdef NIGHT
    vec3 color = vec3(0.035, 0.046, 0.065) + relief * vec3(0.029, 0.033, 0.037) + grainFine * 0.005;
    vec3 metallic = vec3(0.72, 0.59, 0.43);
  #else
    vec2 fiber = floor(vec2(gl_FragCoord.x + gl_FragCoord.y * 0.43, gl_FragCoord.y - gl_FragCoord.x * 0.25)
      * vec2(0.17, 0.46));
    vec3 color = vec3(0.957, 0.936, 0.891) + relief * vec3(0.016, 0.015, 0.018);
    color += grainFine * 0.011 + (grain(fiber) - 0.5) * 0.010;
    vec3 metallic = vec3(0.51, 0.37, 0.20);
  #endif
    vec2 disc = (board - uDisc.xy) / uDisc.z;
    disc.y /= uTilt.x;
    disc.x -= uTilt.y * disc.y;
    float radius = length(disc);
    if (uDisc.w > 0.002 && radius < 1.21) {
      float px = max(0.0008, 1.0 / (uDisc.z * uBoard.z));
      float alpha = (1.0 - smoothstep(1.0 - 0.55 * px, 1.0 + 0.9 * px, radius)) * uDisc.w;
      if (alpha > 0.001) {
        vec2 p = rotate(disc, uTilt.z);
        p -= brush(p);
        float divider = boundary(p);
        float yinYang = smoothstep(-px, px, divider);
        vec2 core = vec2(0.0, divider > 0.0 ? -0.5 : 0.5);
        vec2 fromCore = p - core;
        float r = length(fromCore);
        float a = atan(fromCore.y, fromCore.x + 0.00001);
        float phase = filament(r, a);
        float folds = 0.5 + 0.5 * cos(28.0 * r + 2.0 * a + 1.23 * cos(2.0 * a + 3.0 * r) - uFlow * 0.23);
        float silk = pow(0.5 + 0.5 * cos(phase), 2.5);
        float thread = smoothstep(0.50, 1.0, cos(2.0 * phase + 2.0 * a + 0.95 * sin(29.0 * r + a)));
        float falloff = 1.0 - smoothstep(0.06, 1.3, r);
        float tide = 0.5 + 0.5 * cos(2.0 * a + 3.1 * r - uFlow * 0.29);
        float levels = 0.14 + 0.24 * tide + 0.21 * falloff + 0.17 * folds + 0.09 * silk + 0.038 * thread;
        float eye = 1.0 - smoothstep(0.095 - px, 0.095 + px, r);
        float eyeRim = 1.0 - smoothstep(px * 0.38, px * 1.35, abs(r - 0.095));
        float rim = 1.0 - smoothstep(px * 0.45, px * 1.55, abs(radius - 0.996));
        float echo = exp(-42.0 * abs(radius - uPulse)) * sin(3.14159 * uPulse) * (0.018 + 0.01 * uEnergy);
      #ifdef NIGHT
        vec3 silver = mix(vec3(0.100, 0.152, 0.215), vec3(0.72, 0.80, 0.85), levels);
        vec3 gold = mix(vec3(0.32, 0.22, 0.135), vec3(0.97, 0.81, 0.59), levels);
        vec3 inlay = mix(vec3(0.79, 0.60, 0.35) * (0.85 + 0.14 * silk),
          vec3(0.18, 0.30, 0.42) * (0.79 + 0.25 * silk), yinYang);
        vec3 pigment = mix(mix(silver, gold, yinYang), inlay, eye);
        pigment += (0.048 * eyeRim + 0.047 * rim + echo) * vec3(1.0, 0.87, 0.73) + grainFine * 0.015;
      #else
        vec3 silver = mix(vec3(0.035, 0.064, 0.083), vec3(0.30, 0.39, 0.42), levels * 0.85);
        vec3 gold = mix(vec3(0.979, 0.949, 0.869), vec3(0.76, 0.61, 0.40), levels * 0.76);
        vec3 inlay = mix(vec3(0.88, 0.74, 0.50) - 0.04 * silk,
          vec3(0.073, 0.105, 0.123) + 0.03 * silk, yinYang);
        vec3 pigment = mix(mix(silver, gold, yinYang), inlay, eye);
        pigment = mix(pigment, vec3(0.62, 0.28, 0.19), eyeRim * (0.17 + 0.08 * uEnergy) * (1.0 - yinYang));
        pigment -= (rim * 0.046 + echo * 0.45) * yinYang;
        pigment += grainFine * 0.014;
      #endif
        color = mix(color, pigment, alpha);
      }
      if (uHalo > 0.01 && radius > 1.038) {
        float a = atan(disc.y, disc.x + 0.00001);
        float line = 1.0 - smoothstep(px * 0.2, px * 1.24, abs(radius - 1.112));
        float nick = 1.0 - smoothstep(px * 10.0, px * 28.0, abs(sin(24.0 * a)));
        float major = 1.0 - smoothstep(px * 1.7, px * 6.4, abs(sin(4.0 * a)));
        float ticks = nick * smoothstep(1.122, 1.132, radius)
          * (1.0 - smoothstep(1.142 + 0.031 * major, 1.149 + 0.031 * major, radius));
        float sweep = pow(max(0.0, cos(a - uFlow * 0.17 - 0.7)), 14.0);
        color = mix(color, metallic, uHalo * (line * (0.24 + 0.16 * sweep) + ticks * (0.21 + 0.19 * major)));
      }
    }
    gl_FragColor = vec4(color, 1.0);
  }
`;

function createDust(THREE, common, defines) {
  const geometry = new THREE.BufferGeometry();
  const points = new Float32Array(POINTS * 3);
  const seeds = new Float32Array(POINTS * 3);
  let seed = 1297291;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (let i = 0; i < POINTS; i++) {
    const r = Math.sqrt(random());
    const angle = TAU * random();
    points[3 * i] = Math.cos(angle) * r;
    points[3 * i + 1] = Math.sin(angle) * r;
    points[3 * i + 2] = random();
    seeds[3 * i] = random();
    seeds[3 * i + 1] = random();
    seeds[3 * i + 2] = random();
  }
  geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
  geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 3));
  const veins = { value: Array.from({ length: 8 }, () => new THREE.Vector4()) };
  const traces = { value: Array.from({ length: 8 }, () => new THREE.Vector4()) };
  const dust = new THREE.Points(geometry, new THREE.ShaderMaterial({
    defines, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: { ...common, uVeins: veins, uTraces: traces },
    vertexShader: DISC_FIELD + /* glsl */ `
      uniform vec2 uScreen;
      uniform vec3 uBoard;
      uniform float uDpr;
      uniform vec4 uVeins[8], uTraces[8];
      attribute vec3 aSeed;
      varying vec3 vInk;
      varying vec2 vAxis;

      void main() {
        const float tau = 6.28318531;
        vec2 p = rotate(position.xy, (uFlow * 0.032) + 0.071 * sin(uFlow * 0.43 + position.z * tau));
        vec2 vector;
        float polarity;
        float opacity;
        if (aSeed.y < 0.84 && uDisc.w > 0.007) {
          vec2 local = p - vec2(0.0, boundary(p) > 0.0 ? -0.5 : 0.5);
          float a = atan(local.y, local.x + 0.00001);
          float phase = filament(length(local), a);
          float ridge = smoothstep(0.04, 0.99, 0.5 + 0.5 * cos(phase));
          float nudge = 0.005 * sin(uFlow * (0.7 + position.z) + aSeed.z * tau);
          p += normalize(local + vec2(0.00001)) * nudge + brush(p);
          polarity = step(0.0, boundary(p));
          polarity = mix(polarity, 1.0 - polarity, 1.0 - smoothstep(0.086, 0.100, length(local)));
          opacity = uDisc.w * smoothstep(0.30, 0.66, uDisc.z / 165.0)
            * (0.07 + 0.19 * ridge) * (0.52 + 0.48 * aSeed.x);
          opacity *= 1.0 - smoothstep(0.987, 1.012, length(p));
          vector = rotate(vec2(-local.y, local.x), -uTilt.z);
          p = rotate(p, -uTilt.z);
          p = uDisc.xy + uDisc.z * vec2(p.x + uTilt.y * p.y, p.y * uTilt.x);
        } else {
          int i = min(7, int(floor(8.0 * aSeed.x)));
          vec4 ends = uVeins[i];
          vec4 trace = uTraces[i];
          float lane = fract(aSeed.z + uFlow * (0.30 + 0.16 * position.z));
          float bend = smoothstep(0.0, 1.0, lane);
          p = mix(ends.xy, ends.zw, vec2(bend, lane + 0.11 * sin(tau * lane)));
          vector = (ends.zw - ends.xy) * vec2(6.0 * lane * (1.0 - lane), 1.0 + 0.69 * cos(tau * lane));
          vec2 spread = normalize(vec2(-vector.y, vector.x) + vec2(0.00001));
          p += spread * (aSeed.y - 0.92) * trace.w * sin(3.14159 * lane);
          opacity = trace.z * (0.12 + aSeed.z * 0.20) * smoothstep(0.0, 0.19, lane)
            * (1.0 - smoothstep(trace.x - 0.12, trace.x + 0.02, lane));
          polarity = trace.y;
        }
        vec2 screen = uBoard.xy + p * uBoard.z;
        gl_Position = vec4(screen / uScreen * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.2, 1.0);
        gl_PointSize = (1.24 + 1.27 * position.z * position.z) * uDpr * clamp(uBoard.z, 0.57, 1.28);
        vAxis = normalize(vector + vec2(0.00001));
        vInk = vec3(polarity, position.z, opacity * (0.80 + 0.18 * uEnergy + 0.10 * uPulse));
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vInk;
      varying vec2 vAxis;
      void main() {
        vec2 point = gl_PointCoord - 0.5;
        vec2 fine = vec2(dot(point, vAxis) * 2.0, dot(point, vec2(-vAxis.y, vAxis.x)) * 4.7);
        float coverage = max(0.0, 1.0 - dot(fine, fine));
      #ifdef NIGHT
        vec3 color = mix(vec3(0.68, 0.83, 0.94), vec3(0.98, 0.83, 0.58), vInk.x);
      #else
        vec3 color = mix(vec3(0.64, 0.74, 0.77), vec3(0.51, 0.33, 0.15), vInk.x);
      #endif
        gl_FragColor = vec4(color, coverage * coverage * vInk.z);
      }
    `,
  }));
  dust.frustumCulled = false;
  dust.renderOrder = 1;
  return { dust, veins: veins.value, traces: traces.value };
}

export default function createEffect(ctx) {
  const { THREE, canvas, isDark } = ctx;
  const renderer = new THREE.WebGLRenderer({
    canvas, alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
  });
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const detail = gl.getShaderInfoLog(vertex) || gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program);
    throw new Error("Zhouyi shader failed: " + (detail || "unknown WebGL error"));
  };
  renderer.autoClear = false;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const common = {
    uScreen: { value: new THREE.Vector2() },
    uBoard: { value: new THREE.Vector3() },
    uDisc: { value: new THREE.Vector4(MID, 342, OPEN_RADIUS, 1) },
    uTilt: { value: new THREE.Vector3(Math.cos(TILT), 0, 0.09) },
    uBrush: { value: new THREE.Vector3() },
    uDpr: { value: 1 },
    uFlow: { value: 0 },
    uEnergy: { value: 0.2 },
    uPulse: { value: 0 },
    uHalo: { value: 1 },
  };
  const defines = isDark ? { NIGHT: 1 } : {};
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    defines, uniforms: common, depthTest: false, depthWrite: false,
    vertexShader: BACKDROP_VERTEX,
    fragmentShader: BACKDROP_FRAGMENT,
  }));
  ground.frustumCulled = false;
  scene.add(ground);
  const { dust, veins, traces } = createDust(THREE, common, defines);
  const { mesh, stamp, segment, text, begin, end } = createEngraving(THREE, common);
  scene.add(dust, mesh);
  const ink = makePalette(isDark);
  const layout = TREE[3].map(row => row.slice());
  let elapsed = 0;
  let greetAge = 4;
  let pointerX = MID;
  let pointerY = 342;
  let pointerActive = 0;
  let gazeX = 0;
  let gazeY = 0;
  let selectedRow = EXAMPLE_ROW;
  let selectedCol = EXAMPLE_COL;
  let focusX = gridX(EXAMPLE_COL);
  let focusY = gridY(EXAMPLE_ROW);

  function addTrack(index, ax, ay, bx, by, progress, isYang, strength, spread) {
    veins[index].set(ax, ay, bx, by);
    traces[index].set(progress, Number(isYang), strength, spread);
  }

  function line(x, y, width, weight, yang, alpha, draw = 1, color = yang ? ink.yang : ink.yin) {
    if (yang) {
      stamp(x, y, width * draw, weight, color, alpha);
    } else {
      const length = width * 0.417;
      const offset = (width - length) / 2;
      stamp(x - offset, y, length * draw, weight, color, alpha);
      stamp(x + offset, y, length * draw, weight, color, alpha);
    }
  }

  function symbol(x, y, value, count, width, pitch, weight, alpha, newLine = 1, hue, inherit = 1) {
    for (let i = 0; i < count; i++) {
      const yang = Boolean(value & (1 << i));
      const last = i === count - 1;
      const opacity = last ? newLine : inherit;
      const yy = y + ((count - 1) / 2 - i) * pitch;
      line(x, yy, width, weight, yang, alpha * opacity, last ? mix(0.36, 1, newLine) : 1, hue);
    }
  }

  function stem(ax, ay, bx, by, progress, hue, alpha, thickness) {
    if (progress <= 0) return;
    const steps = Math.max(1, Math.ceil(18 * progress));
    let lastX = ax;
    let lastY = ay;
    for (let i = 1; i <= steps; i++) {
      const t = i * progress / steps;
      const x = mix(ax, bx, ease(0, 1, t));
      const y = mix(ay, by, curveY(t));
      segment(lastX, lastY, x, y, thickness, hue, alpha);
      lastX = x;
      lastY = y;
    }
  }

  function drawTree(age, alpha) {
    let depth = 0;
    while (depth < 3 && age >= splitTimes[depth][0]) depth++;
    const previous = TREE[Math.max(0, depth - 1)];
    const next = TREE[depth];
    const progress = depth ? ease(...splitTimes[depth - 1], age) : 0;
    for (let d = 0; d < next.length; d++) {
      for (let k = 0; k < next[d].length; k++) {
        layout[d][k] = mix(previous[d]?.[k] ?? next[d][k], next[d][k], progress);
      }
    }
    const [rootY, rootRadius] = layout[0];
    const swell = 1 + 0.007 * Math.sin(common.uFlow.value * 1.15);
    const rootAlpha = mix(1, 0.76, depth / 3) * alpha;
    common.uDisc.value.set(MID, rootY, rootRadius * swell, rootAlpha);
    common.uHalo.value = alpha * (depth > 1 ? 0 : 1 - ease(0.02, 0.66, progress));

    // A traveling sprout stays attached to its own parent for its entire movement.
    for (let d = 1; d <= depth; d++) {
      const [y, width, pitch, weight, size] = layout[d];
      const newest = d === depth;
      for (let j = 0; j < (1 << d); j++) {
        const target = treeX(d, j);
        const from = treeX(d - 1, j >> 1);
        const isYang = (j >> (d - 1)) === 0;
        const hue = isYang ? ink.yang : ink.yin;
        const ageOfBranch = newest ? clamp((progress - 0.045 * (j & 1)) / 0.955) : 1;
        const move = ease(0, 0.86, ageOfBranch);
        const originY = d === 1 ? rootY + rootRadius * 0.38
          : layout[d - 1][0] + (d - 2) * layout[d - 1][2] / 2 + layout[d - 1][4] + 15;
        const originX = d === 1 ? from + (isYang ? -0.60 : 0.60) * rootRadius : from;
        const tipY = y - (d - 1) * pitch / 2 - 10;
        const leafy = ageOfBranch > 0.02;
        const growing = newest && ageOfBranch < 0.992;
        if (leafy) {
          const lineAlpha = alpha * (newest ? 0.49 : 0.34);
          stem(originX, originY, target, tipY, move, hue, lineAlpha, newest ? 1.05 : 0.82);
          if (newest) {
            addTrack(j, originX, originY, target, tipY, move, d === 1 ? isYang : !(j & 1),
              alpha * (growing ? 0.82 : 0.22), d === 1 ? 78 : 38);
          }
        }
        const x = mix(originX, target, ease(0, 1, move));
        const atY = mix(originY, tipY, curveY(move)) + y - tipY;
        const carried = d === 1 ? ease(0.12, 0.57, ageOfBranch) : ease(0.09, 0.38, ageOfBranch);
        // The inherited bars fly out first. Only the top line sprouts later.
        const add = d === 1 ? ease(0.20, 0.89, ageOfBranch) : ease(0.36, 0.94, ageOfBranch);
        const item = LEVELS[d - 1][j];
        const prominence = alpha * (newest ? 1 : d + 1 === depth ? 0.79 : 0.69);
        // Leave a gap between both copies as they move apart from the same parent.
        const openWidth = d === 1 ? width * mix(0.77, 1, move) : Math.min(width, 2 * Math.abs(x - from) - 5);
        const visible = prominence * carried * ease(1.5, 8, openWidth);
        symbol(x, atY, item.lines, d, Math.max(1.5, openWidth), pitch, weight, visible, add);
        text(item.name, x, atY + (d - 1) * pitch / 2 + size * 0.73 + 5,
          size, hue, prominence * ease(0.57, 0.98, ageOfBranch), 0.8);
      }
    }
  }

  function drawPair(age, alpha) {
    const reveal = ease(PAIR_OPEN, PAIR_OPEN + 2.65, age);
    const fork = ease(PAIR_OPEN + 0.24, PAIR_OPEN + 3.15, age);
    const pair = ease(MERGE_START, MERGE_DONE - 0.38, age);
    const set = ease(MERGE_DONE - 1.18, MERGE_DONE, age);
    const matrix = ease(GRID_START, GRID_AXIS_DONE, age);
    const conclusion = ease(GRID_AXIS_DONE - 0.30, GRID_DONE, age);
    const beforeGrid = alpha * (1 - matrix);

    for (let i = 0; i < TRIGRAMS.length; i++) {
      const { lines, name } = TRIGRAMS[i];
      const x = mix(treeX(3, i), rowX(i), reveal);
      const r1 = mix(TREE[3][3][0], ROWS.upper, reveal);
      const r2 = mix(TREE[3][3][0], ROWS.lower, fork);
      const topX = mix(x, gridX(i), matrix);
      const topY = mix(r1, GRID.heading, matrix);
      const rowIconX = mix(x, GRID.label, matrix);
      const rowY = mix(r2, gridY(i), matrix);
      const topColor = i === selectedCol ? ink.detail : ink.yin;
      const rowColor = i === selectedRow ? ink.detail : ink.yang;
      symbol(topX, topY, lines, 3, mix(42, 31, matrix), mix(11, 7, matrix),
        mix(3.7, 2.4, matrix), alpha * reveal * (i === selectedCol ? 1 : 0.90), 1, topColor);
      symbol(rowIconX, rowY, lines, 3, mix(42, 30, matrix), mix(11, 7, matrix),
        mix(3.7, 2.4, matrix), alpha * fork * (i === selectedRow ? 1 : 0.90), 1, rowColor);
      text(name, topX, topY + mix(30, 22, matrix), mix(19, 16, matrix), topColor, alpha * reveal);
      text(name, mix(x, 24, matrix), mix(r2 + 30, rowY, matrix), mix(19, 16, matrix), rowColor, alpha * fork);
    }

    text(ROLE_UP, 38, ROWS.upper, 17, ink.sub, reveal * beforeGrid, 0.9);
    text(ROLE_DOWN, 38, ROWS.lower, 17, ink.sub, fork * beforeGrid, 0.9);

    if (pair > 0) {
      const upper = TRIGRAMS[EXAMPLE_COL].lines;
      const lower = TRIGRAMS[EXAMPLE_ROW].lines;
      const sampleX = mix(MID, gridX(EXAMPLE_COL), matrix);
      const sampleY = mix(ROWS.stackY, gridY(EXAMPLE_ROW), matrix);
      const separation = mix(mix(30, 15.75, set), 7.5, matrix);
      const pitch = mix(10.5, 5.0, matrix);
      const thickness = mix(4.1, 1.75, matrix);
      const markWidth = mix(81, 28, matrix);
      const aX = rowX(EXAMPLE_COL);
      const bX = rowX(EXAMPLE_ROW);
      const gutter = aX - ROWS.step / 2;
      const upperX = mix(mix(aX, gutter, ease(0.10, 0.32, pair)), sampleX, ease(0.56, 1, pair));
      const lowerX = mix(bX, sampleX, ease(0.07, 1, pair)) - 21 * Math.sin(Math.PI * pair);
      const upperY = mix(ROWS.upper, sampleY - separation, pair);
      const lowerY = mix(ROWS.lower, sampleY + separation, pair);
      const sampleAlpha = alpha * ease(0.003, 0.13, pair);
      const width = mix(42, markWidth, pair);
      const narrow = ease(0.19, 0.32, pair) * (1 - ease(0.57, 0.74, pair));
      const upperWidth = mix(width, 16, narrow);

      if (matrix < 0.998) {
        const lead = beforeGrid * 0.53 * ease(0.0, 0.22, pair);
        if (lead > 0.007) {
          const upperRise = ease(0.19, 0.40, pair);
          const gutterRun = ease(0.31, 0.56, pair);
          const towardStack = ease(0.53, 0.98, pair);
          const lowerRun = ease(0.18, 0.95, pair);
          const entry = ROWS.lower - 19;
          const exit = ROWS.lower + 32;
          stem(aX, ROWS.upper + 46, gutter, entry, upperRise, ink.yin, lead, 0.90);
          segment(gutter, entry, gutter, mix(entry, exit, gutterRun), 0.81, ink.yin, lead * gutterRun);
          stem(gutter, exit, sampleX + 4, ROWS.stackY - 37, towardStack, ink.yin, lead, 0.90);
          stem(bX, ROWS.lower + 46, sampleX - 3, ROWS.stackY + 1, lowerRun, ink.yang, lead, 0.90);
          addTrack(0, gutter, exit, sampleX + 4, ROWS.stackY - 37, towardStack, false, lead * 1.5, 23);
          addTrack(4, bX, ROWS.lower + 46, sampleX - 3, ROWS.stackY + 1, lowerRun, true, lead * 1.5, 23);
        }
        symbol(upperX, upperY, upper, 3, upperWidth, pitch, thickness, sampleAlpha * (1 - narrow * 0.70), 1, ink.yin);
        symbol(lowerX, lowerY, lower, 3, width, pitch, thickness, sampleAlpha, 1, ink.yang);
        const names = beforeGrid * ease(0.56, 0.75, pair) * (1 - set);
        text("坎上", upperX + upperWidth / 2 + 29, upperY, 17, ink.yin, names);
        text("离下", lowerX - width / 2 - 29, lowerY, 17, ink.yang, names);
      }
      text("既济", MID, ROWS.stackY + 74, 29, ink.detail, beforeGrid * set, 3);
      text("坎上　离下", MID, ROWS.stackY + 111, 17, ink.sub, beforeGrid * set, 0.6);
      if (matrix > 0.002) drawMatrix(matrix, conclusion, alpha);
    }
  }

  function drawMatrix(open, settle, alpha) {
    const left = GRID.x - GRID.column / 2;
    const right = gridX(7) + GRID.column / 2;
    const top = GRID.y - GRID.row / 2;
    const bottom = gridY(7) + GRID.row / 2;
    const rules = alpha * ease(0.20, 0.94, open);
    for (let n = 0; n <= 8; n++) {
      const x = left + n * GRID.column;
      const y = top + n * GRID.row;
      const strength = n === 0 || n === 8 ? 0.50 : n === 4 ? 0.36 : 0.25;
      stamp(x, (top + bottom) / 2, 0.82, bottom - top, ink.rule, rules * strength);
      stamp((left + right) / 2, y, right - left, 0.82, ink.rule, rules * strength);
    }
    const selectedX = focusX;
    const selectedY = focusY;
    const focus = alpha * ease(0.28, 0.90, open)
      * (0.93 + 0.045 * Math.sin(common.uFlow.value * 1.2) + 0.08 * common.uPulse.value);
    stamp(selectedX, selectedY, GRID.column - 1, GRID.row - 1, ink.focus, focus * 0.125);
    stamp(selectedX, top - 7, 18, 1.25, ink.detail, focus * 0.80);
    stamp(left - 5, selectedY, 1.25, 18, ink.detail, focus * 0.80);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const lower = TRIGRAMS[row].lines;
        const upper = TRIGRAMS[col].lines;
        const initial = EXAMPLE_ROW === row && EXAMPLE_COL === col;
        const offset = (col + row) / 14 * 0.71;
        const formed = initial ? ease(0.91, 1, open) : ease(offset, offset + 0.28, settle);
        if (formed < 0.003) continue;
        const x = gridX(col);
        const y = gridY(row);
        const selected = selectedRow === row && selectedCol === col;
        const copy = (1 - formed) * 10;
        const topHue = selected ? ink.detail : ink.yin;
        const bottomHue = selected ? ink.detail : ink.yang;
        // The two three-line halves visibly converge before the cell settles.
        symbol(x, y - 7.5 - copy, upper, 3, 28, 5, 1.75, alpha * formed * 0.91, 1, topHue);
        symbol(x - copy * 1.23, y + 7.5 + copy * 0.37, lower, 3, 28, 5, 1.75, alpha * formed, 1, bottomHue);
      }
    }
    const upper = TRIGRAMS[selectedCol];
    const lower = TRIGRAMS[selectedRow];
    const name = HEXAGRAM_NAME[lower.lines | (upper.lines << 3)];
    text(name + "　" + upper.name + "上" + lower.name + "下", MID + 20, 626, 19, ink.detail, focus, 1.1);
  }

  function drawTitle(index, opacity) {
    const chapter = index % TITLES.length;
    const [title, subtitle] = TITLES[chapter];
    text(title, MID, 53, chapter ? 35 : 43, ink.text, opacity, chapter ? 3 : 8);
    if (subtitle) text(subtitle, MID, 94, 16, ink.sub, opacity, 0.8);
  }

  function render() {
    begin();
    for (const trace of traces) trace.set(0, 0, 0, 0);
    const age = elapsed % CYCLE;
    const disperse = ease(RETURN, RETURN + 2.45, age);
    const returnToRoot = ease(RETURN + 1.05, CYCLE - 0.12, age);
    common.uDisc.value.w = 0;
    common.uHalo.value = 0;
    if (age < PAIR_OPEN + 2.40) drawTree(age, 1 - ease(PAIR_OPEN, PAIR_OPEN + 2.40, age));
    if (age >= PAIR_OPEN && disperse < 1) drawPair(age, 1 - disperse);
    if (age >= RETURN + 1.05) {
      const radius = mix(128, TREE[0][0][1], returnToRoot);
      common.uDisc.value.set(MID, TREE[0][0][0], radius, returnToRoot);
      common.uHalo.value = returnToRoot * returnToRoot;
    }
    let ch = 0;
    while (ch < CHAPTER_STARTS.length && age >= CHAPTER_STARTS[ch]) ch++;
    if (!ch) drawTitle(0, 1);
    else {
      const t = ease(CHAPTER_STARTS[ch - 1], CHAPTER_STARTS[ch - 1] + 0.88, age);
      drawTitle(ch - 1, 1 - ease(0.0, 0.56, t));
      drawTitle(ch, ease(0.40, 1.0, t));
    }

    // Fill the whole disc with microparticles, then spend fewer vertices on the sparse paths.
    const full = ease(35, 115, common.uDisc.value.z) * common.uDisc.value.w;
    dust.geometry.setDrawRange(0, Math.round(mix(4700, POINTS, full)));
    common.uBrush.value.set(
      (pointerX - common.uDisc.value.x) / common.uDisc.value.z,
      (pointerY - common.uDisc.value.y) / common.uDisc.value.z,
      pointerActive,
    );
    end();
    renderer.render(scene, camera);
  }

  function resize(width, height, ratio) {
    const dpr = Math.min(ratio > 0 ? ratio : 1, 1.5, Math.sqrt(1_000_000 / (width * height)));
    common.uDpr.value = dpr;
    renderer.setDrawingBufferSize(width, height, dpr);
    common.uScreen.value.set(width, height);
    const wide = ease(570, 1080, width);
    const artSize = Math.min(height * 0.91, width * mix(0.88, 0.477, wide));
    const centerX = width * mix(0.50, 0.725, wide);
    common.uBoard.value.set(centerX - artSize / 2, (height - artSize) / 2 - 3, artSize / BOARD);
  }

  resize(ctx.width, ctx.height, ctx.dpr);
  if (ctx.reducedMotion) render();

  return {
    resize(width, height, ratio) {
      resize(width, height, ratio);
      render();
    },
    onGreet() { greetAge = 0; },
    update(frame) {
      const dt = Math.max(0, Math.min(0.10, frame.delta));
      elapsed = Math.max(0, frame.elapsed);
      const working = frame.mood === "running" || frame.directorState === "working_tools" || frame.directorState === "streaming";
      const waiting = frame.mood === "review" || frame.directorState === "waiting_approval";
      const rested = frame.directorState === "sleepy" ? 0.58 : 1;
      const target = clamp(frame.energy * 0.79 * rested + (working ? 0.19 : waiting ? 0.10 : 0));
      const energy = common.uEnergy;
      energy.value = mix(energy.value, target, 1 - Math.exp(-1.6 * dt));
      greetAge = Math.min(4, greetAge + dt);
      const greet = ease(0, 0.55, greetAge) * (1 - ease(0.85, 3.1, greetAge));
      common.uFlow.value += dt * (0.65 + 0.38 * energy.value + 0.10 * clamp(frame.companionCount / 5) + 0.16 * greet);
      common.uPulse.value = mix(common.uPulse.value, Math.max(clamp(frame.ripple), greet * 0.72), 1 - Math.exp(-6 * dt));

      const screen = common.uScreen.value;
      const board = common.uBoard.value;
      const x = ((frame.pointerX * 0.5 + 0.5) * screen.x - board.x) / board.z;
      const y = ((frame.pointerY * 0.5 + 0.5) * screen.y - board.y) / board.z;
      const intent = clamp(frame.pointerActive);
      const approach = 1 - Math.exp(-4.0 * dt);
      pointerX = mix(pointerX, x, approach);
      pointerY = mix(pointerY, y, approach);
      const near = intent * (1 - ease(125, 259, Math.hypot(x - MID, y - 342)));
      pointerActive = mix(pointerActive, near, approach);
      gazeX = mix(gazeX, (x - MID) / MID * near, approach);
      gazeY = mix(gazeY, (y - 342) / MID * near, approach);
      common.uTilt.value.set(Math.cos(TILT - gazeY * 0.11), gazeX * 0.085, 0.09 + gazeX * 0.065);

      const age = elapsed % CYCLE;
      const col = Math.round((x - GRID.x) / GRID.column);
      const row = Math.round((y - GRID.y) / GRID.row);
      const gridHover = age >= GRID_DONE && age < RETURN && intent > 0.44 && col >= 0 && col < 8 && row >= 0 && row < 8;
      selectedCol = gridHover ? col : EXAMPLE_COL;
      selectedRow = gridHover ? row : EXAMPLE_ROW;
      focusX = mix(focusX, gridX(selectedCol), approach);
      focusY = mix(focusY, gridY(selectedRow), approach);
      render();
    },
  };
}

// The bitmap captions are generated offline from Noto Serif SC (SIL OFL 1.1).
// The small, single-channel atlas needs no installed fonts or worker image decoding.
function makeCaptionAtlas(THREE) {
  const pixels = new Uint8Array(ATLAS_COLS * ATLAS_ROWS * ATLAS_CELL * ATLAS_CELL);
  const data = atob(ATLAS_RUNS);
  let offset = 0;
  function unpack(value) {
    pixels[offset++] = (value >> 4) * 17;
    pixels[offset++] = (value & 15) * 17;
  }
  for (let ptr = 0; ptr < data.length;) {
    const code = data.charCodeAt(ptr++);
    const length = (code & 127) + 1;
    if (code & 128) {
      const value = data.charCodeAt(ptr++);
      if (value === 0) offset += length * 2;
      else for (let k = 0; k < length; k++) unpack(value);
    } else {
      for (let k = 0; k < length; k++) unpack(data.charCodeAt(ptr++));
    }
  }
  const atlas = new THREE.DataTexture(pixels, ATLAS_COLS * ATLAS_CELL, ATLAS_ROWS * ATLAS_CELL, THREE.RedFormat);
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.generateMipmaps = true;
  atlas.needsUpdate = true;
  return atlas;
}

const ATLAS_CHARS = "一三上下两中丰临为乾井人仪保兑八六列剥十升卦叠合同否周咸嗑噬四困在坎坤壮复大太夬夷妄妹姤孚实家小少履屯巽师归恒损断旅无既明易晋有未极比泰济涣添渐爻生留畜益相睽离艮节萃蒙蛊行观解讼谦象豫贲蹇过遁阳阴随需震革颐鼎";
const ATLAS_CELL = 48;
const ATLAS_COLS = 10;
const ATLAS_ROWS = 11;
const ATLAS_RUNS = [
  "/wD/AP8A/wCZAAEiELYAAQUQjAADBbmHY5MAAwSodlKPAAIFQhCCAAEoQJMAAgRDEY8AAwWHZUGEAAFWIMEAA4/tu0CcAAEccJUAAW/DjAADBv//1JMAAwf/",
  "/+SPAAkf/+0wAABv/ZUgiwAAEYQAAwz/7tSOAAMI//+xhAADr+yFIK8AARgQjQADj//5IJwAAq/6EJMAAwTv/lCLAAMG//4QkwADBv/+II8AAh7/5YIAA5//",
  "/nCLAAE9lIMAAwz//mCOAAIH/vmFAAPP//+ArwABr8ONAAKP/+CcAAMH///CgwAARY5VBF7///gQigADBv/+EJMAAwb//hCPAAIe/8CCAALP/9KEAAAQhgAC",
  "Bv+0ggACDP/8jwALB/75AAByAAAB7//irwADB//+YIwAAo//4YsAAAKIiAF4eISIBJ////5QggABv++N/wD+gu4AQIoAAwb//hCTAAMG//4QhAAAEIkACB7/",
  "0AAAAv//kIQAAMmHAAev/3AAAAz/+48ACwj++QEG/TAABP//oKEAAEWMVQR////5EIsAAo//4YsAAAKHzALf//6EzADLgrsAcIIAAAGDEQIT//qCEQK//iGF",
  "EYsAAwb//hCTAAMG//4QgwABCNOFAAwCIQAAHv/QAAAG//8wgwACCP+ghgAHLv/5AAAN//uPAAsH/vgAPv/UAAj//0CCAABAnQABv++K/wH+/oLuAECLAAKP",
  "/+GUAAIO/vaRAAIC//mCAAK//hCRAAMG//4QkwADBv/+EIMAAk/+UIQACwr+3FAe/9AAAAr/+oQAA07++hCFAAcH//9QAA3/+osAAAOCqgqs//2q7///YAv/",
  "/IIAAQX5nQAAAZARjAACj//hlAACHv/2kQACAv/5ggACv/4QigAAIIUAAwb//hCEAAAmjQACBv/+gwADAd/v94QADAr/9xAe/9AAAB7//s2DzIL/AMCFAAcB",
  "7//AAB3/+osAAAKCqgqt//2qqZmZUC//9IIAAi7/sbsAAo//4ZQAAh7/9pEAAgL/+YIAAr/+EIoAAbxhhAACBv/+hQABz4CEAAEE3IXMA87//9yCzADOgv8A",
  "gIMACwr/4AAe/9AAAG//yISIA4eHd2CGAAaf/+EAHv/5jwACB/74hAACb//VglUDz//9MLoAAo//4ZQAAh7/9pEAAgL/+YIAAr/+EIoAAr/+hoNmAmr//4Rm",
  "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",
  "DP/6AAAM//mEAAIF//eDAAHv/YMAAgv/+r8AAo//4ZQAAh7/9oMAAwHP//KFABGP/5AAb/sADf+r/3AC7/we//WFAAK//5GDEQMX//4hgxECGf/7jAADBv/+",
  "EIQAAQaAhAATCv/hAB7/0ABv/3AAAv/3AAB/73CJAAwE//4gAAb//1AADf/4hAAIBf/9qpqau//8gwACj//BvwACj//hlAACHv/2hAACLv/hhQARj/+QAK/1",
  "AAv/vv8gAK//Tv/1hQACv/+AgwADBv/+EIMAAgj+/IwAAwb//hCEAAI++hCDABMK/+EAHv/QAG//cAAC//cAAH/vcIkADAr/+QAAAe//sAAe//eEAAgF//yN",
  "//2J//2CAAMF//4wvwACj//hlAACHv/2hAACBLtAhQARj/+QAe/AAAn/r/oAAG//bf/1hQACv/+AgwADBv/+EIMAAgn/+YwAAgb//oQAAwHf/7KDABMK/+EA",
  "Hv/QAG//cAAC//cAAH/vcIkAAj//4oIABr//0QAv//aEAAgG/+UH/vcA3ZSCAAIu//XAAAKP/+GUAAIe//aNABGP/5AG/0AAAWSv4wAAP/99//WFAAK/6SCD",
  "AAMG//4QgwACBZcwgwAAAodVAkn//oRVBFr///0wggATCv/hAB7/0ABv/3AAAv/3AAB/73CJAAK//2CCAAaP79AAP//0hAAHA4YgCP74ARCDAALP/4DAAAKP",
  "/+GUAAIe//aNAASP/5AL+YIACQHvgAAAH/8+//WFAAE0EIQAAwb//hCKAAID7u+F/wPv///+gv8F/u/u7u+QggATCv/hAB7/0ABv/3AAAv/3AAB/73CIAAIG",
  "//uDAAZv/5AAX//zhwAKCP74AAHZAAAJ//zBAAKP/+GUAAIe//aNAASP/5BPwYIACQj8EAAABrYO//WMAAMG//4QiwCHEQMX//4hhxGDABMK/+EAHv/QAG//",
  "cAAC//cAAH/vcIgAAi7/4oMABhjJEAB//+GHAAoI/vgACv+hAF//4sEAAo//4ZQAAh7/9o0ABI//kN4gggABHtKEAAIe//WMAAMG//4QkwADBv/+EIsAEwr/",
  "4QAe/9AAb/9wAAL/9wAAf+9wiAACv/9AhwACn//QgwAAAoJVClr/+lSP//wh3/9ghAAAVrsAAo//4ZQAAh7/9o0AA4//h+ODAAGuMIQAAh7/9YwAAwb//hCT",
  "AAMG//4QiwATCv/hAB7/0ABv/3AAAv/3AAB/73CHAAII//aIAAK//7CDAA0F/v//7///7v7u73j/+4UAAIesAAEFIIwAAo//4ZQAAh7/9o0AA4//qSCCAAEF",
  "04UAAh7/9YwAAwb//hCTAAMG//4QiwATCv/hAB7/0ABv/3AAAv/3AAB/73CHAAJv/2CHAAMB7/+QhACCEQIY/viDEQIu//OFAAC3rAABX9OMAAKP/+GUAAIe",
  "//aNAAKP/5CDAAECEIUAAh7/9YwAAwb//hCTAAMG//4QiwATCv/hAB7/0ABv/4AQAv/4ARCP73CGAAIF//aIAAMD//9ghwACCP74gwACf/+ghAABAearAAMD",
  "7/5QiwACj//hhQABG1CMAAIe//aNAAKP/5CLAAIe//WMAAMG//4QkwADBv/+EIsAEwrqMAAe/9AAb/9wAAHv9wAAf+9whgACXv5QiAADCP//MIcAAgj++IMA",
  "Aq//UIQAAQX1mwCPEQMt///4igADEI//4YUAAa/4jAACHv/2jQACj/+QiwACDv/1jAADBv/+EJMAAwb//hCLABMBEAAAHv/QAG//t3d5//t3d7//cIUAAgX/",
  "w4QAAQIhggACLv/9iAACCP74gwACv/+AhAABC/aaAAEE75L/AJCKAAJ/7+CEAAMH//+hiwACHv/2jQACj/+QhwAGCJmHZY//9IwAAwb//hCTAAMG//4QjwAP",
  "Hv/QAG//7d3dzM3d3e//cIUAAn/5EIQABwWs3bqa7//5iAACCP74gwADj//8qYOZAs//kJkAAAGPVQdUVVVUIAAAAoeIAs//+YSIBJ////4wigACHv/2jQAC",
  "j/+QhwACAke/gv8A84wAAwb//hCTAAMG//4QjwAGHv/AAG//cIUAAn/vcIQAAhr9UIYAAQFJg/8A84gAAgj++IMAAD+I/wDxsQAAAoe7Arqqq4S7ALqCqgBA",
  "igACHv/2jQACj++QiQAEA9///8CMAAMG//8QkwADBv//EI8ABh7/0ABv74CFAAJ//3CDAAID34GJAAAsgv8AkIgAAgj++IMAAQbvh/8AgNIAAh7/9Y0AAo//",
  "gIoAA2///TCMAAIG//yUAAIG//yQAAYe/4AAb/9ghQACfsggggACAY+jigADBv//+IkAAgj/+YQAASe9hO4B24TTAAId62CNAAJ+xxCKAAIu2mGNAAIG7IKU",
  "AAIG7IGQAAUdxgAAbraGAAAShAABBbOLAAMD7bgwiQACCO2khgCEEdUAAQEQjgAAAYwAAAGQAAAQlgAAEJEAAAGCAAABnAAAEIwAABH/AP8A/wD/AP8A/wD/",
  "AP8A/wD/AP8AtwACFDEQgwACBDIQpAABWVGCAAEBMI8AAQJRlgABFRCGAAFXIKYAAQFiuAABIxGMAAMEdUIRkAADL/7dYIIAAx//7nCPAAOamGYQjwAHn/6V",
  "IAAB2iCOAAQG/ZUQEocAAQhAiQACG+pAhQACz+pikgABA5KQAAMBn8cglgABCFCEAAMBh2QyiwABAlCGAAKP7tmLAAMI///4kAADLv/4IIIAAx7/+SCPAAPf",
  "//sQjwAH3///gAAAT+aOAAYJ///3T7cghQABj/eJAAMB3/oggwAEA////TCRAAID/mCQAAMJ//kglQABX/aEAAMB///mhACGEQEs+YYAAn//s4sAAwf//3GQ",
  "AAIu//KDAAIe//SQAALP/9CPAAMD///iggACCv+AjQAGDf/+Yk///oXuAv//ookAAj7/04MAAwn//3GMAAEBEIMAAgLv+pEAAr//5ZQAAwLv/4CDAAMB7/8w",
  "gwAABIj/AMOFAAJ/72CLAAIH//6RAAIu//ODAAIe//WQAALP/+GPAAMH//+QggACA//4ggACq3UghwAGP//7AE//64W7Av//+4kAAwj//iCCAAIe//mNAAgE",
  "7KhjAAAB78ORAAMu//9QiwCDiA+HiHiIjf//+wa5iEAB7/4QgwABAZqEqgypz//7AAAVQhEAf/9wiwADB//+EJAAAi7/84MAAh7/9JAAAt//4Y8ABAz//zAW",
  "ggAIv/9QAADf//wghgAGf//1AE//0IUAAu//gokAAwHv/6CCAAJv/6CNAAMF///XggAB6xCRAAMG///iiwAIrczMzf///szMgrsHF//9QAHv/hCLAAtf/6EA",
  "AD//6xCP/2CLAAMH//4QkAACLv/zgwACHv/0kAAC3//hjwAPP//7AB0QAABf/9AAAe//xIcABr//0QBP/9CEAAMB7/8gigACf//hggABz/uOAAMF//8wggAA",
  "2ZMAAs//+Y8AAt//4oQABwf+9AAB7/4QiwALb/+AAAA//6EAf/9giwADB//+EJAAAi7/84MAAh7/9I8AAwHf//KPAA+P//QAC0AAAB3/9AAD//9ghgAHAu//",
  "gABP/9CEAAMB7/8wigAJL//yAAAE/7EAAYwAAwb//hCCAAC8kwACb//8jgADAv//sIQABwf/9QAB7/4QigAMEH//gAAAP/+QEH//YIsAAwf//hCQAAIu//OD",
  "AAYe//QAAJwgiwADAe//848AD9//sAAKcAAACf/2AAb//zCGAAcG//4gAE//0IQAAwHv/zCGAA4CpiAACv+gAAAK+QAArDCLAAIH//2DAACekwACHv/8hAAA",
  "eYgAAwX//2CEAAcH//UAAe/+EIsAC3/vcAAAP/+QAH//YIsAAwf//hCQAAIe//ODAAYe//QABf/UiwADAe//9Y4AEAT//0AACKAAAAf/9QAI//4QhgAHC//4",
  "AABP/9CEAAMB7/8whgAOAv/riIn/mIiIj+h4iv/liwACCP/8gwABjyCSAAIK//eDAAID76GHAAMJ//4QhAAHB//1AAHv/hCEAAAohYgLz/9gAAA//5AAf/9g",
  "iwADB//+EIsAAAGDEQIu//ODEQcu//URPv/+UIoAAwHv//eOAA8K//sAAAXQAAAE78EAC//7hwAHP//iAABP/9CEAAMB7/8whgABAu+M/wChigACCf/6gwAB",
  "b1CSAAIDrICDAAMd//wghgACDf/6ggAKAhAAB//1AAHv/hCEAAEb3ITMC+//YAAAP/+QAH//YIsAAwf//hCLAAEK/oX/AO+F/wDvgv8A9IoAAwL//umOAAYu",
  "/+IAAAPiggAFNhAAHv/3hwAHj/9wAABP/9CEAAMB7/8whgADAv/+MoczAyn//XCKAAIL//iDAAFPgIkAiBECEAEBgxEDr///1IYAAj//4oIACi6xAAf/9QAB",
  "7/4QiwALr/9QAAA//5AAf/9giwADB//+EIsAAAODVQJv//eDVQJe//iDVQBBigADA//+vI4ABn//5hAAAOeFAAJP//OHAAff/5QAAE//0YQAAwHv/zCGAAIC",
  "//6IAAII/viLAAIM//aDAAE/sIkAAb/vh/8A/oP/AO+C/wH+IIUAEH//5mZmZ9/8IAf/9QAB7/4QiwALr/9AAAA//5AAf/9giwADB//+EJAAAh7/8oMAAg7/",
  "9I8ABAX//o4QjAAHAd///DAAALyFAAJ//9CGAAgF///nAABP/9CFAALv/zCGAAMC//4QhwACCP74iwACHv/zgwABH+GJAAA1jlWCRABUhgAAz4b/CNQI//UA",
  "Ae/+EIsAC7//QGcAP/+QAH//YIsAAwf//hCEAAFbIIkAAi7/84MAAh7/9Y8ABAb//V8wjAADBv//8oIAAY8ghAACv/+QhgARC///kAAAT//lVVVERVVV7/8w",
  "hgADAv/+EIcAAgj++IsAAi//4YMAAQ30owARBP/8VERESf//6Aj/9QAB7/4QiwALz/8h72A//5AAf/9giwADB//+EIMAAgLv1IkAAi7/84MAAh7/9I8ABAj/",
  "/C9gjAADDf//84IAAU9wgwADAv//QIYACT///5AAAE///++D/wPv//8whgADAv/+EIcAAgj++IsAAl//sIMAAQr3owACCf/zggALB//+EAf/9QAB7/4QiwAL",
  "3/4a/vUv/5AAf/9giwACB//+hAADC//+UIgAAi7/84MAAh7/9I8ABAr/+g+gjAADb///84IAAR7QgwACBv/9hwARr///kAAAT//RERn/+RES//8whgADAv/+",
  "EIcAAgj++IsAAn//kIMAAQj7owACLv+QggALDP/6AAf/9QAB7/4QggACBNzchMwMzf//3///fv+QAH//YIIAAAKHVQJa//6EVQOf///4iAACLv/zgwACHv/0",
  "jwAEDP/4DOGMAAPf///zggABCvSDAAIL//iGAAADgv8NkAAAT/+wAAn++AAA3ZWHAAMC//4QhwACCP74iwACn/9ggwACBv4gjQABA5SEAAAijAACf/0QggAL",
  "Lv/2AQf/9QAB7/4QggAAAoSIDr//yIeHiIeHXv+QAH//YIIAAQT+hv8A74b/AP6C7gAghwACLv/zgwACHv/0jwAEHv/1CfSLAAQG/37/84IAAQb7gwACL//z",
  "hgAQCfyf/5AAADy2EAAJ//gAABCIAAMC//4QhwACCP74iwACz/8ggwACBP9gjQADCP/YMIIAAU1QigACAd/2gwALb//iAAf/9QAB7/4QhAAAEIIABF/vcAAB",
  "ggAGL/+QAH//YIMAhxEDGP/+IYYRABCIAAIu//ODAAYe//QAAAEQiwAET//iBvmLAAQd9h//84IAAgLvQIIAAn//oIYABD/if++QhQACCf/4ggABCmCGAAMC",
  "//4QhwACCP74igACAe/8hAACAe+wjQAJDf//+zAAAAf5EIkAAwf//qSCAAuv/6AAB//1AAHv/hCDABMBzFAAAG//gBAK5hAAP/+QAH//YIsAAwf//hCQAAIv",
  "//ODAAYe//QAAAnTiwAFj//ABP4QigAEj3Av//ODAAGvwIIAAt//QIYABL9Qj++QhQACCf/4ggABj/iGAAIC//6IAAII/viKAAIE//mFAAHP4o0ABE///4IQ",
  "ggABr8OJABId/E7/swAB7/9QAAf/9QAB7/4QhAASP/sgAG//cAA//8UQP/+QAH//YIsAAwf//hCQAAIv//KDAAce//QAAG/+UIoABb//cAHvYIkABQT3AC//",
  "84MABl/2AAAF//yGAAUF9QB/75CFAAgJ//gAAAX+/6GFAAMC//5Uh0QCSv/4igACCP/0hQABn/eNAAOf//4QgwACHf5AiAASj+MF//4wBv/+EAAH//UAAe/+",
  "EIQAEgj/0wBv/3AAr//9UD//kAB//2CLAAMH//4QiwCEEQI//+KDEQcu//URFP//94kABgL//zAAr8CJAAULYAAv//ODAAYd/iAAC//1hgAGHWAAf++QjYPM",
  "Csu+//3MzM////0QhAAAAoL/AO+G/wLv//mKAAIL/+GFAAFv/IwAAwHv//eEAAIE//aHABMD7kAAr//RC//4AAAH//UAAe/+EIQAEgHv/RBv/3AD//5QAD//",
  "kAB//2CLAAMH//4QigAFA+7v///+gv8D7////oL/AO+D/wBwiAAGB//8AAB/9YkABQIAAC//84MABgf/oABP/7CGAAYTAAB/75BYg4gAj4L/BqiIiHh3dxCE",
  "AA4C7/8iGv/7IhLv/zEa/9WKAAIu/5CFAAIv/0CLAAMG///RhQACn/9whgATC/UAAC//9C//8gAAB//1AAHv/hCFABGP/2Bv/4AL/9MAAD//kAB//2CLAAMH",
  "//4QiwAARYJVA1Sf/9WDVQRe//hFVYJEACCIAAcM//YAAC/9EIsAAi//84MABgHv9gC//zCJAAJ/75CEAAAugv8AoIoADgL/1wAK//kAAO//IAR0EIoAAl//",
  "QIUAAgz/sIsAAwz//2CFAAId//aGABN/UAAAC//0j/+gAAAH//UAAe/+EIUAET//kG//gF/6EAAAP/+QAH//YIsAAwf//hCQAAJv/6CDAAIO//SOAAdP/9EA",
  "AAz/gIsAAi//84QABI//Nf/5igACf++QhAAFv///+vgBiQALAVQQAAz/9wAB7/8gjQABr/yGAAII//OLAAJP//uGAAMF//9ghAABBeSCAA8G/7Lv/zAAAAf/",
  "9QAB7/4QhQAHHv9wb/9w73CCAAY//5AAf/9giwADB//+EJAAAo/vgIMAAh7/9Y4AB6//YAAABv/0iwACL//zhAAEHf/d/9GKAAJ/75CDAAAEgv8C959QjQAH",
  "Hv/1AAHv/yCMAAIB7/aGAAIE//uLAAKv/+KHAAKv//SEAAEHMIMAA0YI//mCAAcH//UAAe/+EIUABgbKEF//mMKDAAY//5AAf/9giwADB//+EJAAAr//QIMA",
  "Ah7/9I0ACQP//RAAAAHv/SCKAAIv//OEAAAGgv8AQIoAAn/vkIMAAAyC/wL4L/WNAAc///IAAe//IIwAAgb/0YYAAwHf/1CJAAMD//9whwADLv/9EIoAAi7/",
  "4oIABwf/9QAB7/4QhwAFA8///7YgggAGP/+QAH//YIsAAwf//hCPAAMB7/4QgwACHv/0jQACC//0gwACj//BigACL//zhQACv//5iwACf++QgwAHb//9//gK",
  "/1CMAAdv/8AAAe//IIwAAgv/cIcAAo//0YkAAgr/+4gAAwf//6CKAAKv/2CCAAcH//UAAe/+EIYAEASv7/+I/+kwAAA//5AAf/9giwADB//+EI8AAgT/+oQA",
  "Ah7/9I0AAl//kIMAAy7/+xCJAAIv//OFAAM///wgigACf++QggAIAu//aP/4A//3jAAHv/+AAAHv/yCEAABghgACP/0QhwACP//4iQACP//RiAADAd//9YkA",
  "AgT/+4MABwf/9QAB7/4QhQARBL/4b/9wj//nAAA//5AAf/9giwADB//+EI8AAgj/9YQAAh7/9IwAAwHf/BCDAAMI//+xiQACL//zhQADr///04oAAn/vkIIA",
  "CQv/+An/+ACP/6GKAAgD//8wAAHv/yCDAAECwIYAAZ/2iAADC///QIgAAr//QIkAA2///RCIAAId/+KDAAcI/9IAAe/+EIQAEgW//4Bv/4AH//+hAD//gAB/",
  "/2CLAAMH//4QjwACDf/AhAACHv/0jAACCv/jhAAEAd///DCIAAIv//OEAAAIgv8B/mCJAAJ/75CCAAp//4AJ//gAHf/9QIkACAr/+gAAAe//IIMAAQXQhQAC",
  "Au/AiAADBf//0YcAAgX/94oAAw3//3CIAAKf/0CDAAcEhRAAAe/+EIMAExbP//gAb/9wAI//+QAstxAAf/9giwADB//+EI8AAl//UIQAAh7/9IwAAn//QIUA",
  "A0///+aIAAIv//OEAAZv/Tv///kQiAARf++QAAAF//cACf/4AAT///ogiAAIT//iAAAB7/8ggwABCdCFAAIJ/zCJAALP//uHAAId/5CKAAMG///QhwACBv/2",
  "iAADAe/+EIIADQTv//9wAG//cAAJ//9AgwACf/9giwADB//+EI8AAc/7hQACHv/0iwACBf/1hgAAB4L/ALOHAAIv//ODAAcG/9IBz///1YgAEn/vkAAAPv5g",
  "AAn/+AAAb///6TCGAAkB3/9QAAAB7/8ggwABDdCFAAE++IoAA1///5CGAAGP+osAAwHf//SHAAJO/3CIAAMB7/4QggANAd//5QAAb/9wAAC/74CDAAJ//2CL",
  "AAMH//4QjgACBv/ihQACHv/0iwACTv5QhwAEr////oKGAAIv//ODAARv+yAAHIL/AKOHAA5/75AAA+/DAAAJ//gAAAiC/wBwhgACHP/3ggADAe//EIMAAT/Q",
  "hQABv7CKAAMM///5hQACA/+hjAACj//4hgACAu/3iQADAe/+EIMADE/9QAAAb/9wAAAu/2CCAAMQj/9giwADB//+EI4AAi7/QIUAAh7/9IoAAgTv04gAABuC",
  "/wH+goUAAi//84IABgf/kAAAAb+C/wCThgALf++QAD74EAAACf/4ggACn//ChgADAs/+YIIAAwHv/4WCVQJWz+eEAAIF/RCKAAADgv8AoIQAAhz7EIwAAi//",
  "+oYAAi3+YIoAAu/+EIMAAQnyggAHX/9wAAAEqBCDAAJ//2CLAAMH//4QjgABv+WGAAIe//SKAAJO+yCIAAEBv4P/AHCEAAIv//OCAAGf1YMAABmD/wGUEIQA",
  "BX/vkAb8MIIAAgn/+IIAAgf+IIYAAk3/w4MAAQHvh/8AUIMAAS7ijAAEj///+yCDAAGfoY0AAgv/+4UAAgPf1IcABhmql3n//hCDAAcBYAAlMo//cIUABVmY",
  "d8//YIsAAwf//hCNAAIK/UCGAAIe//SJAAIG/3CKAAAJgv8B1jCEAAcv//MAADz6IIQAAH+C/wH+cIQABH/vkJ1ggwACCf/4gwAAaIYAAin/1oUAAM+H/wBQ",
  "gwABzjCMAAAMgv8AwYIAAQb4jgACB/76hQACTvoQhwAFAUjv///9hwAEON///2CFAAETjoL/AFCLAAMH//4QjQABr6KHAAIe//WJAAGfs4wAA27//BCFAAYv",
  "//MAB/xAhQAEA8///VGFAAN/75BRhAACCf74igADGP/GEIUAAF6G/wDogwABCeONAAQC7//WIIIAAV9gjgACA+/1hAACB/1QigADG///+ogAAy3//0CGAAQB",
  "z///IIsAAwf//xCMAAE81YgAAh7/84gAATzmjQACA7/yhgAFL//yBcxQhwACB+/ShgACj/+AhQACCf/4iQACSe6UhwABAleDdwJ2UxCDAAGNII4AAk76EIIA",
  "AQK0kAABKFCDAAIDvnGLAAMD///jiAACB//7iAACX//4jAACB//8jAACAscQiAACHdpAhwACAtgQjgABB5CGAAQu2kB7UIkAASlQhgACfbYQhQACCeyBiAAC",
  "AahAlAABBrGPAAEGwIMAAQEQlgABbYGNAALf2TCIAAIG/pGIAAIu61CMAAIH7HGMAAEBEIkAAQEQiQAAEJgAAwEQABCTAAABiAAAEKEAAAKRAAAQnAAAQY4A",
  "ATMQiQABAkGJAAECEI4AABD/AP8A/wD/AP8A/wD/AP8A/wD/AP8AtgAFAQAAATEQjAADGZh2MIMAAwO5hmOVAAEGMI8AAhuWMLUAAESoAAJHVCGUAAMGh2Uw",
  "jwABA1GEAABDkAAHA65AAAT+3LSLAAMf//1AgwADBf//1JQAAgGP448AA1///aWcAAASlQACAu9glAAABJEABI///TIQkgADCv/+YI8AAwj+uWCCAALf2nSN",
  "AAgDn//2AAT//5KLAAIe//OEAAME//4QigABB+2G7gTt3v/+QI4AA8///4OMAAFpMI0AAZ5AlAADHP/5EIUAAUggiwABT7KQAAV//9I+64ORAAIJ//SQAAkJ",
  "//6AAAAB7//mjAABBK+C/wORBP/+jAACHv/zhAADBP/+EIoAAASHuwCrgv8A5I0ABAb//8yAjAACj/yGi2YCaf/3hAABN2eGd4JmAGeCdwO////DhQACb+t2",
  "iWYDZ+/9QI8ABn//sATv/4CJAAECIIQABgn/8wAAG0CMAAIM//WCAAME//4giwABFr+C/wXJxgT//hCLAAse//MAAEEAAAT//hCTAARM///FIY0ABB3//yT3",
  "jAAAj5D/ALKDAABeh+4D7////oLuA+3d3eeFAABvjv8A+I8ABn//sABP//aFAAUbUAAAHOSEAAYJ//MAAJ/lhQASJiAAADowAB7/4QACAAb/+wAAMogACznf",
  "///rcwAABP/+EIsACx7/8wAE/CAABP/+EIsACwXd7//ty6iL///oEI4ABZ//9gC/cIsAAo//pIpEBEVK//6yiwAEEJ///2CEAAABhgACb//Eg0QBQzODRARF",
  "7//6EI4ABm//sAAH//2FAAcf/XZmv/9wAYIRBxn/9BEV//9ghAATP+pmZ9/lAD//oAB+UAn/9gAB3UCFAAEDjYL/AfYQggADBP/+EIsACw7/8wAd/9MABP/+",
  "EIwAAxJGeb6D/wH9MI4ABgX//5AAPvmLAAKP74CLAAIH//qMAAMD///5jQACb/+gggADA4dlMIMAAu//QI4ACBBv/7AAAM//oYQACB7//u7///gd/oT/AO+C",
  "/wD0hAAAP4T/DZBv/0AE//cL/+EACv/mgwAHAlrf/riP/+GDAAME//4QhwAAHILMC9///szv//8wBP/+EI4AAQFag/8C/tkgjQAHPv/6AAAH/8KKAAKP75CL",
  "AAII//mMAAMd//+xjQACb/+gggADBv/+UIIAAwHv/zCFAAEJk4cACE//sAAALP/9MIMABx7/gBCP/5MEglUCW//4g1UAQYQAFD//dEXv/GCf/7vP//+u//u8",
  "3///cIIABwipdCAAH//igwADBP/+EIcAAAeCiAuf//qIh4d3IAT//hCMAAoTac///smIv///5IwAAwHP/7GCAAK//mCJAAKP75CIAAWrEAAH//mMAAOv//4g",
  "jQACb/+gggACBf73gwADAe//MIUAAgv/uIaICK//2IiIff//5oMABh7/gAB//yCDAAIJ//KJABQ//0AA7/cAz/z/l4iHr/6v+4iId0CHAAI//+KDAAME//4Q",
  "iwACDv/yhAADBP/+EIkAEAN4rO//2+lCAAACfP/+IAZQiQADC//7EIIAAx3/+zCIAAKP75CHAAYI/9QAB//5iwAAB4L/ALKNAAJv/6CCAAoF//cAA7MAAe//",
  "MIUAAAuQ/wH+EIIABh7/gBB//zCDAAIJ//OCAAEDQIQAET//QAHv+AL/0d+gAAB/+Qv9UIoAAi//4oMAAwT//hCLAAIe//OEAAME//4QiQAHBoh2UyEY/CCD",
  "AARK/jFv9YkAAp//oYMABALf//kghwADj++QBIZVBn///3EI//mLAABfgv8CQDQQiwACb/+gggAKBf/3AB3+YAHv/zCFAAML//gjhDMEMl//4yODMwAxgwAG",
  "Hv+AEH//MIMAAgn/84IAARz2hAARP/9AAe/4Bv9gn/sAAd/iBf/1igACL//igwADBP/+EIsAAh7/84QAAwT//hCIABKO3czMzd3f/+QL3d3t3f/d//9ghwAC",
  "Cf/5hQAEPf//6TCGAASP75AK/oT/B/7+7u7jCP/5igAABYL/BP4AOut0igAQb/+wK8zMvf/9zO//+QHv/zCFAAIL//WGAAIv/+CJAAYe/4AQf/8wgwACCf/y",
  "ggACn/9wgwARP/9AAe/4CvsAX/9QA/9gAe/8igACL//igwADBP/+EIsAAh7/84QAAwT//hCIAAlbu7vMzLz///0YgrsFy7u////0hwACj/9whQAFA9////pA",
  "hQADj++QAIkRAwAH//mKAApO//3//hAATP/YMIgAEG//oBiIiIv//ImIh3UB7/8whQACC//2hAAEIgAe/+GJAAYe/4AQf/5Ig5kIjP/6iZmK///5gwASP/9A",
  "Ae/4DuMAP/+ACPoAAL//EIkAAi//4oMAAwT//hCLAAse//MAAApgAAT//hCNAAMK//5ihQADj//4MYYAAgj/1IUAAgMgK4L/AfxyhAACj++QiwACB//5iQAM",
  "Be//hP/+EAAAbv/6QIcAAm//oIIAAgT/94MAAwHv/zCFAAIL//aDAAUB3lAe//KJAAYe/4AQf/9Lg8wC/8qsgswDu7u6EIIAET//QAHv919gAC//cB7RAACv",
  "/IoAAi//4oMAAwT//hCLAAoe//MAAH/4AAT//okAEQnNy5hlz//UAACM3LqGOf//cIcAAq/6IIUAAy7TAI+D/wBggwACj++QiwACB//5iQANb//mBP/+EAAA",
  "A9//+RCGAAJv/6CCAAMF//gBggADAe//MIUAAwv/9QGCEQob//gM//QAAGyFEIQABh7/gBB//zCCAAMF79gwiQARP/9AAe/4yQAAHP0gfiAAAEz7igACL//i",
  "gwAGBP/+EAABIIMAAAGDEQwu//QRFP//kQT//7cghwACAUe/gv8F/BAAABSMg/8AxIcAAhv+YIYACL/+UAXf///VEIMABY/vkAABEIQABgYQAAAH//mIAAcI",
  "//wwBP/+EIIAAxv//9OGAAJv/6CCAAoF//gAAEUAAe//MIUAAwv/9U6C7gvv//+K//UAAJ//6yCDAAYe/4AQf/8wggAFb///5wcwhwAMP/9AAe/5UAAAAUEA",
  "Q4IAAgT/wokAAi//4oMABgT//hAACtODAAEE/oL/Df7//u/v///4Bf/+f+pAiQAEf////VCDAAAYgv8AkIYAAwPfogKFVQhZ///4EBn//jCEAAaP75AABulR",
  "gwAGj8MAAAf/+YcACAGf/4AABP/+EIMAA6///jCFAAJv/6CCAAoF//cAAu9wAe//MIUAAwv/9RSFRAgZ//cAAM/vtBCDABAe/4AQf/8wAAAH///WIQf8YYYA",
  "Bj//QAHv+AKCIgISIhKCIgNO//5QiAACL//hgwAHBP/+EABv/mCCAAABg0QDWIZVVIJEB0IE//4F//swhwAFJ9/93//3ggAFAWz/7//5hgAFb9UAA+7vgv8B",
  "/u+C7gMwAEv4hQAGj++QAAX//oLdB97//mEAB//5hwAIPP+zAAAE//4QgwADCf//wIUAAm//oIIRChb/+BIr//kB7/8whQACC//2hgAHB//5AAL//0CEABEe",
  "/4AQf/8wAAGf/+gQAAB//WCFAAY//0AB7/c/g/8D7///74P/APODAIQRAj//4oMRBxT//iEU///4hwADDu7dQIMABgT//hBv//eGABA5//thFt//MAAEn//H",
  "Jd//QIQAASvnggCJEYIAAFKFAAaP75AABf/+g7sG///1AAf/+YYAAgXv1oIAAwT//hCEAAKv//SFABBv/6DO7u7v///u7///cO//MIUAAgv/9oYABwX/+wAG",
  "//4QhAALHv+AEH//MAA8/9cgggADCP/6EIQABj//QAHv+ASCMwREOf/5NIIzAUMwggABBf6C/wD+hv8A74b/AHCGAAIe//WEAAcE//4QB///kIMAEhOM/5UQ",
  "AAAH7SBIvthRAAAI7/eDAAIFyBCWAAaP75AABf/5gwAG7/9AAAf/+YUAAwGv5xCCAAME//4QhAACHf/1hQADb/+gNIdEBEMR7/8whQADC//1A4MACEQAA//9",
  "EAr/+YUACR7/gBB//zFJ/6WEAAMRz/+xhAAQP/9AAe/4AABDAAAH/vYAAUGFAAABhFUCj//lg1UCWP/+g1UBVCCGAAIe//OEAAcE//4QAJ//94MAE4ynfmVW",
  "ZmZlmGf+uGVVZmZlv/9wggABAxCXAAaP75AABf/5ggAHAe/+AAAH//mFAAJu6BCDAAME//4QhAACA8/BhQACf/+QiQADAe//MIUAEAv/9QzGEAAD73AB7/8w",
  "Hv/0hQASHv+AEH//Jv/9qau7zN3u7s//+YQAEj//QAHv+AAB7+ySCP/2AQf+ynCJAAJP/9CDAAID//6MAAIe//OEAAgE//4QABz//iCCAAIQAJ+P/wD4nAAG",
  "j++QAAX/+YIABwHv/hAAB//5hAACS9cQhAADBP//EIUAARQQhQAEf++QAFOEAAYqMAAB7/8whQAQC//1DP/czM7/+zC//2Bv/8CFAAYe/4AQf/8ihf8G65dC",
  "FP//IIMAEj//QAHv+AAC7/6BCP/2AQf//FCJAAJv/8CDAAME//4QiwAQHv/zAABmAAAE//4QAAPv/3CDABMH/4RUNFREVURVVURElEVUn//+UJAAAQFAiAAG",
  "j++QAAX/+YIABwHv/hAAB//5gwABB7aGAAME//kQggAAM4kABY/vgADPpYIRBxLP5gAB7/8whQAQDP/0DP/YiIv//VCP75C//2CFAAwe/4AQf/8wv//+yoZC",
  "gwACn/9ggwARP/9AAe/4AAT/9wAH//YACf/zigACf/+ggwADBP/+EIsAEB7/8wAD/4AABP/+EAAAj++QggAFA6//IAhAhgAGBvoQAH//gYYAASxziAABCfiI",
  "AAaP75AABf/5ggAHAe/+EAAH//mDAAABggABS2KDAAFkEIIAAgHeUIgAEJ//cAC//+7//+///6EB7/8whQAQDP/zDP+wAAf/8wBf/8P//RCFAAke/4AQf/8w",
  "bnUxhgACLv9QgwARP/9QAe/4AQb/8wAH//YAC//RigACj++AgwADBP/+EIcAgxEQLv/0ES3/+hAE//4QAAAe/1CCAAZO//0QHv2DhDMGMl//5QC/94cAAi//",
  "t4dmAp//socABo/vkAAF//mCAAcB7/4QAAf/+YcAB0/+qIiIh2d4gogCjP/4iAAFn/9gAL/+g1UG7/6RAe//MIUADw3/8wz/sAEI//MAHv/s//eGAAce/4AQ",
  "f/8wQocAAgO5uYQAET//MADv+AAJ/8AAB//2AA3/gIoAAq//YIMAAwT//hCHAANv7//+gv8A7oL/CKAE//4QAAADhoMABs/v9wAN//6F7oL/AoH+UIcAAC6L",
  "/wH+UIYABo/vkAAF//mCAAcB7/4QAAf/+YcAAE+M/wDChwAFr/9AAL/+gwAG7/wAAe//MIUACx3/4gz/sAAH//MAC4L/ANGGABIe/4AAf/8w61EAARAAABAA",
  "HP1ghAARP/+oif/4AAz/oAAH//YAL/+AigAC3/8wgwADBP/+EIcAABWCVQte//hFVEREIAT//hCHAAav/6EADf/ThSIEPv/4NMOIAAIv//eHRAOf//xQhgAG",
  "j++QAAX/+YMABu/+EAAH//mHAAJP/8OHMwM7//6ihwAQv/8gAL/+EAAAAe/8AAHv/zCFAAse/+EM/7AAB//zAAaC/wBQhgATHv+REY//MO/9u83dy83dy9//",
  "+iCDABI//+zN//gAL//7IAf/9gBf//swiAACA//9hAADBP/+EIsAAg7/8oQAAwT//hCHAAYppgAADf/QhQADHv/gAYkAAi//9IcAAm//4YcAEY/vkAAF//7N",
  "3d3N//4QAAf/+YcAAk//wIcAAgr/+IgAEN/9AAC//hAAAAHv/AAB7/8whQAOL//ADP+wAAf/8wAC7//7hwATHv/+/v//MO/8ma//qa//qZ//6zCDABI//0AA",
  "7/gAb/u/0wj/9gCP+c/liAACBv/4hAADBP/+EIsAAh7/84QAAwT//hCLAAIN/9CFAAIO/+GKAAIv//WHAAJv/+GHAAaP75AABf/8gogHif/+EAAH//mHAAJP",
  "/8CHAAIK//eHABEB7/oAAL/+EAAAAe/8AAHv/zCFAA4//5AM/7AAB//zAACv//KHABIe/7VVr/8w7/cADv4ADv4ADv+QhAATP/9AAe/4AL/zX/0H//YAz+Fv",
  "/zCHAAIL//OEAAME//4QiwACHv/zhAADBP/+EIsAAg3/+oWqAq//4YoAAi//9IcAAm//4YcABo/vkAAF//iDAAbv/hAAB//5hwACT//AhwACCv/3hwARA//3",
  "AAC//hAAAAHv/AAB7/8whQAOX/9wDP+wAAf/8wAAj//1ggABBSCCABIe/4AAf/8w7/cAHv4QHv4QHv+QhAATP/9AAf/DAu+wLv9n//YC75Ae/7CHAAIv/7CE",
  "AAME//4QiwACHv/zhAADBP/+EIsAAg3/+4WqAr//4YoAAi//9IcAAm//4YcABo/vkAAF//mCAAcB7/8QAAf/+YcAAk//wIcAAgr/94cABgb/8wAAv/6CEQcS",
  "7/wAAe//MIUAE3//MAz//c3O//MAAu///hAAAAsQggASHv+AEI/8Ee/3AB7+EB7+EB7/kIQAEz//QABTAAj+MAz/p//3Bv4gCv/ihwACj/9AhAADBP/+EIsA",
  "Ah7/84IABTeBBP/+EIsAAg3/0IUAAg7/4YoAAi//9IcAAm//4YcABo/vkAAF//mCAAcB/+gAAAf/+YcAAk//wIcAAgr/94cABQn/0AAAv4X/BfwAAe//MIUA",
  "C5/9AAz/2IiM//MAC4L/A6AAAFyDABIe/5AAWVAB7/cAHv4QHv4QHv+QhAACP/9AggANHfcAC/+X//YL9wAH//KGAAIB7/qFAAME//4QiwALHv/zAli+6lAE",
  "//4QiwACDf/QhQACDv/higACL//0hwACb//hhwAGj++QAAX+xIMABmUQAAAH//mHAAJP/8CHAAIK//eHAAYM/3AAAL/+g1UG7/wAAe//MIUAEr/5AAz/oAAH",
  "//MAn/y///gAALuDAAIf/3CCAAwB7/cAHv4QHv4QHv+QhAACPtgQggANf7AACP4n//YfsAAF/6CGAAIJ/+KFAAME//4QiwALHv/83//XIAAE//4QiwACDf/l",
  "hUQCXv/higACL//0hwACb//hhwAFj++QAAJCiAACB//5hwACT//AhwACCv/3hwAGLv4gAAC//oMABu/7AAHv/zCEABMB7/MAC//AAQj/oQf/wS7//4AC+YMA",
  "ARqVgwAMAe/3AB7+EB7+EB7/kIQAAQIQggAOAe0QAAAzCP/1jhAAAFYQhgACT/9AhQADBP/+EIkABhNov////pSCAAME//4QiwACDf/+he4C7//higACL//1",
  "hgADEG//4YcAAo/vkIsAAgj/+YcAAk//wIcAAgr/94cAAW/5ggAMz/4QAAABzHIAAe//MIQAEwT/sAAM/nAAA2IAb/wQBv//+Rr3iQAMAe/3AB7+EB7+EB7/",
  "kIkAAQrSgwADB//3lIoAAgHP9oYAAwT//hCGAAMBV5zvgv8B+2GDAAME//4QiwACDf/RhREFLv/hAAMwhwACL//0hwACX//hhwACj++QiwACB//5hwACT//A",
  "hwACCv/3hwABv+KCAAG+pIYAAwHv/zCEAAUH/0AABVKDAAkH/6EAAJ///+/1iQANAe/3AB7+EB7+EB7/gkCIAAEqIIMAAgf/9oIAAQRghgACCv9ghgADBP/+",
  "EIYAAQHvg/8B2DCEAAME//4QiwACHf/QhQAFHv/hAB3khwACL//6h4gCv//hhwACj++QhwAGCJmHZVz/+YcAA0///c2F3QPc3//3hgACA+9gggAAEYQABgGb",
  "uYr//zCEAAEL+4cAAY/3ggAAC4L/APWJAA0B7/cAHv4QHv4QHv+b844AAgj/9oIAAS74hgABn9SHAAME//4QhwAEb////ZSGAAME//4QiwACDf/QhQAGDv/g",
  "AK//YIYAAy///s2F3QPc7//hhwACj++AhwACAke/gv8A94cAAk//6IeIAo3/94YAAQn6igAFE4////4QhAABL+OGAAIr/DCCAAQBv////IkADgHv9wAe/hAe",
  "/hAe/+/9II0AAgf+9oIAAr/voYQAAgn6IIcAAwT//hCHAAMM/+lRhwADBP/+EIcAB2qaqqmv//qag6oHqa//+pv///mGAAIu//SHAAJv/+GHAAKP75CJAAQC",
  "z///84cAAk//wIcAAgn++IYAAS/BiwADBP///IUAAY9ghQACBe5ghAAAGoL/AFCGAAwH/u7//+7v/+7v/+7vgv8AwIYAAAqFuwm+//67u73///4gggACAr1Q",
  "iAACBP/9iAACBPcQiAACBP/9iAAAaoKqAqmZmoWqBqmZmqqZmZiGAAIv//SHAAJv/+GHAAKP/3CKAAM///5ghwACT//AhwACCv/3hgABvSCMAALP/+SEAAEB",
  "+IUAAgO9cYYAA37//4CGAAADjncAUIYAAAeLmQOJmYkgggABCIGJAAIE7YKJAAAwiQACBO2SowACLutxhwACbskwhwABfsaLAAIM2nKIAAJO2TCHAAIJ62GF",
  "AAEFwo0AAp/ZMIQAAQeQhQABKnGHAAMCnewwvwAAEJYAABCkAAEBEIgAAAGJAAABjAAAAYoAAAGJAAEBEIYAAQEQjQAAIoYAAAGRAAEBIP8A/wD/AP8A/wD/",
  "AP8A/wD/AP8A/wD/AIoAAQVilwABAkGYAAEkIYwAAwR1QhCEAAAQjgABB0CZAAMGZDIQkwADB2UyEJMAATMRtgAAFIwAAw3+yFKOAAMHuYdgggADBv63QowA",
  "Axh2QxCFAAOP7tsQigADCP//wYMAAwTtyqSMAAI/+1CYAAMf///SkwADH///0pMAA9/u2xCcAAAUhgABuUCNAAGvcIsAAz///9WOAAMJ//+QggADCP//+YwA",
  "Ay///kCFAAJ//8SLAAMH/vsggwADBP//s4wAA4///nCHAAAWjgADHv/8MJMAAx3//CCTAALf/9WNAAGaUY0AAa9whQAB3/2MiAOK//oQigACf//7jwACCf73",
  "gwADCv//MIwAAi7/4oYAAn/vgIsAAgf/+YQAAgT//owABAHf/+hAhwABr7KNAAIe//qUAAIe//qUAALf/5CNAAKv/ZiCiAV4eIiIh4eCiAOK//oQhAAAz5D/",
  "ANOKAAK///aPAAIJ/veDAAIN//yNAAIv/+CGAAJ/75CLAAIH//mEAAME//4QiwADBv//YIcAAwf+/UCMAAIe//qUAAIe//qUAALf/5CNAACvkP8A44QAAt//",
  "UoIzBDIyEiIjgzMDKf/+kokAAwLv/+GPAAIJ/veDAAIv//eNAAIv/+GFAAMQj++QggAAEIcAAgf/+YQAAwT//hCLAAMM//+Yh4gDn///94wAAh7/+ZQAAh7/",
  "+ZQAAt//kI0AEq//gjMzKP76IzJv75IzMyj//YKEAALf/zCDAAMDdTIQgwACB//6igADBv//kIYAAaoQhgACCf73gwACX//zjQAGL//hAABIMIIABn/vgAAA",
  "CcOHAAIH//mEAAME//4QiwACX//8h8wEzcu7u7mMAAIe//mUAAIe//mTAAMB3/+AgwAAIIgAEa//YAAABv/4AAA//3AAAAb/+oUAAt//QIMAAwj//5CDAAII",
  "//qKAAML//8whQACBv/ChgACCf73gwACj/+whAABAbWGABEv/+EAAG/8dmZmr//GZmav/lCDAAWFAAAH//mEAAME//4QiwACz/+QmQACLv/4lAACHv/4lAAC",
  "3/+AggABBeiIABGv/3AAAAf/+AAAT/+AAAAH//qFAALf/0CDAAIH/viEAAIH//qKAAI///qGAANO/v1AhQACCf73gwACz/9hhBECK/9ghQAFL//hAABviv8B",
  "+RCCAAV/swAH//mEAAME//4QigACBv/8iAABBiCPAAIu//iUAAIu//iFAAAxhgAAJoVmAu//toJmAo//wocAEa//cAAAB//3AAA//3AAAAf/+oUAAt//QIMA",
  "Agf+94QAAgf/+oQACV3N3d3c3N///s2E3QDcgv8A9oUAAgn+94IAAAKJ/wD2hQASL//hAQBv/6REVK//tEREr//pEIIABQz/YAj/+YQAAwT//hCKAAQe//2V",
  "EIYAAX/UjwACL//3lAACL//3hAACAuwwhQAAT43/Af5ghgARr/9wAAAH//cAAD//cAAAB//6hQAC3/9AgwACB/74hAACB//6hAAAKIOIA4n//8iGiIKHAISF",
  "AAkJ/vgAuAAG//yag6oEqc///3CEABEv/+ELkG//gAAAf++AAACP74CDAAUF//cI//mEAAME//4QigAEr/3P/+2F3QPe//9xjgACL//3hQABSzCMAAIv//aE",
  "AAIc/+WFAAAEhUQC7/+UgkQDj//8YIYAEa//cAAAB//2AAA//3AAAAf/+oUAAt//QIMAAgf++IIABHIAB//6iQADBv//MJAACAn++Ab/cAr/4oUAA4//90CE",
  "ABEf/+Bf+F//gAAAj++QAACP74CEAATf/yf/+YQAAwT//hCCAAAQhQAFBf/jn+/chswC///3jgADP//2AYMAAgLf5YQAhxECT//2hBEDr///gIsAAt//cIIA",
  "Ak//8ocAEa//cAAACP/1AAA//3AAAAf/+oUAAt//QIMACgf++AAABfwgB//6iQACHf/5ggADJ2UyEIgADBERGf74Lv/2Hv+AADGDAAK//3CCABQBVVVv/+bv",
  "/9//gAAAf++QAACP74CEAASP/5f/+YQABwT//hAAAAPWhQAFLf0wr/9whQADAe//YY4AAj//9IQAAwv//4CDAAGP74T/AP6G/wDvgv8A+IoAAwHv/3CCAAJf",
  "//KHABGv/3AAAAn/9AAAP/9wAAAH//qFAALf/0CDAAoH/vcAAC7/wgj/+okAAm//4YIAAz///UCHAAMD7u/vg/8L/p/+IAHdpjEAAe/7gwACAd/ugv8O7u7/",
  "/4AAAH/vkAAAj++AhAAET//Z//mEAAgE//4QAAAc/4CEAAa/sgCf/4AQhAADAe//MIUAAAGHiAKv//qEiAS////7IIIAACWFVQNUn//8hFWCRABCigADAe//",
  "cIIAAl//8ocAEa//cAAACv/zAAA//3AAAAf/+oUAA9//M9yCzAq9//7MzO///hf/+ogAAwHf/1CCAAI///OJABJVVVv/+kVEU7/3AAHv//gAA//ihAATARE/",
  "/+IREW//gAAAf++QAACP74CEAAUe/9n/+QGDEQkV//4hERGf//kQggAGCfgAAJ//cIYAAu//QIYAAK2GzAPv///cg8wAy4K7ADCKAAJ///yTAAMB7/9gggAC",
  "X//yhwARr/9wAAAL/+EAAD//cAAAB//6hQAC3/8xgogLjv///IiIh4d3B//6iAACB//6gwACP//hiwAQCP73AAAC78EAAe//YQAG/0CGABEv/+EAAG//gAAA",
  "f++QAACP74CEAAYO/8j/+Qz+gv8F7////v/vgv8AkIIABo1AAACf/8iFiAOJ//9AjgACf//8lAADn//cMJIAAwLv/1CCAAJf//KHABGv/3AAAA3/wAAAP/9w",
  "AAAH//qFAALf/0CCAAMN///3hAACB//6iAACLv/igwACP//iiwAPCf74AAAI/0AAAv//MAAJ9ocAES//4QAAb/+BERGP75EREY/vgIQABQbtN//5A4NVAkj/",
  "/oJVgkQAIIIAAEGCAAKf/+yF3QPN//9AjgADn//bQJMAA7//qnCSAAMC//9QggACX//yhwARr/9wAAAe/5AAAD//cAAAB//6hQAJ3/9AAAAQX///94MAAwEH",
  "//qIAAKv/1CDAAI//+KLAA8J/vcAAB34AAAD//9QAA6QhwAJL//hAABv//7//oP/A/7//4CFAAMRCP/5hAACBP/+jQACn/9whQADAe//QI4AA7//qYCTAAPf",
  "/3fAkgADA///MIIABF//8gAQhQARr/9wAAA//2AAAD//cAAAB//6hQAC3/9AggAEn////WCDAAIH//qHAAIF//eEAAI//+KLAA4J/vcAAF+wAAAE//9wACmI",
  "ABEv/+EAAG//pVVVr/+1VVWv/4CGAAIH//mEAAMF//4QjAADn/+AEIQAAwHv/0COAAPf/3bAkgAEAv//U/KSAAMF//8gggAEX//yA9WFABGv/3AAAG//IAAA",
  "P/9wAAAH//qFAAvf/0AAAAHv///8/GCCAAIH//qHAAMd//wwgwAFP//iAAASiAAMCf73AADdEAAABf//kIoAES//4QAAb/+AAAB/74AAAI/vgIYAAgf/+YQA",
  "AwT//hCMAAKf/3CGAALv/0CNAAQC//9S8pIABAX//yH3kgADBv/+EIIABU//8Qz/YIQABq//cAAAn/uCAAc//4AAAAf/+oUABd//QAAABYL/CPdf+zAAAAf/",
  "+ocAA6//+BCDAAY//+IAAK1AhwAFCf73AAbiggADB//+sIoAES//4QAAb/+AAACP75AAAI/vgIYAAgj/+YQAAwT//hCMAAOf/7iYhIgDif//QI0ABAX//yDo",
  "kgAECf/9AM2LAIYRAhj//IMRBV//8o//+IQABq//cAAB3/WCAAc//3AAAAb/+oUAEd//QAAAC//a//gJ/+YAAAf/+oYAAwf///OEAAYv/+EAB//2hwAFCf73",
  "AAgwggADCf/60ooAES//4QAAb/+AAAB/75AAAI/vgIYAAgf/+YQAAwT//hCMAASf//283YPMA83//0CNAAQJ//wAvpIABQz/+ACPUIkAAAKG7gPv///+gu6F",
  "/wBggwAGr/9wAAX/wIIABz//oRESKf/6hQAR3/9AAAA//2f++AHP/4AAB//6hgAFT///9ABFglUHf//2VX///5GGAAIJ/veFAAML//bligARL//hAABv/4AA",
  "AH/vkAAAj++AhgACCv/5hAADBP/+EIwAA6/97XGEAAMB78cQjQAFDf/4AG9gkQAFP//0AE/RigCGRANe//luiEQAEIMABq//cAAK/1CCAAc///7u7v//+oUA",
  "Ed//QAAAr/0H/vgAPv/3AAf/+oUACQLvvv/0AK/v//6C/wT+/u7u5IYAAgn+94UAAx7/89qKABEv/+EAAG//gAAAf++QAACP74CFAAMEz//5hAADBP/+EIwA",
  "BFhk7/6khAAAMY8ABU//8wAv0ZEABY//wAAN95EABA7/9AwwjAAFr/9wAD/5gwAAL4X/APqFABHf/0AAAv/0CP74AAb//0AH//qFAAYt+B7/9AABghECT//i",
  "gxEAEIYAAgn+94UABD//0K4QiQARL//hAABv/4AQEI/vkAAQj++AhAAEAp/9//mEAAME//4QjQADCf//x4QAAQigjgAFn//AAAz4kAAHAd//cAAI/iCQAARf",
  "/+IJwIwABa//cAC/wYMAAAqF/wD6hQAR3/9AAAr/gAf++AAAv//BCP/6hAAFAt5QHv/0hAACP//hiwACCf73hQAEf/+gj1CJABEv/+EAAG//cAAAf++AAAB/",
  "74CDAAUBfv+H//mEAAME//4QjQADP//7EIQRAa/5jQAHAe//YAAH/jCPAAcF//4QAAP/sJAABI//sAP1jAAFr/9wB/wggwAHAWiZmYhq//qFABHf/0AAP/sA",
  "B/74AAA///UI//qEAAU+sgAe//SEAAI//+KLAA0J/vcAAAN0AAC//2BfwIkAES//4ABI3//IiIjP/8iIiM//gIMABVz//Rf/+YQAAwT//hCNAADPhv8D/v//",
  "kIwABwf//RAAAu/BjwACDP/3ggABv/eQAAXf/2AA3RCLAASv/3BvsYkAAgb/+oUAEd//QAC/wQAH/vgAAAr+9wj/+oMABgXWAAAe//SEAAI//+KLAA0J/vgV",
  "e+6SAAL//hAu9YkAES//5Y36j//szMzv/+zMzO//gIIABgv///QI//mEAAME//4QjAACB//+haoDr///+YwAAh3/9YIAAZ/6jwACX//AggACX/9QjgAGBP/+",
  "EABvsIsAA6//ZPiKAAIH//qFABHf/0AG/SAAB/74AAAD//YI//qDAAYEIAAAHv/0hAACP//iiwAOCf/+7/+SAAAI//kADPwQiAARL////VBf/4AAAH/vkAAA",
  "j++AggAGCf//cAf/+YQAAwT//hCMAAI+//qFAAOP//10jAACf/+wggACP/+AjQADAd//w4IAAgz/5I4ABgr/+QAAHfmLAAOv/2RAigACB//6hQAJ3/9AL8IA",
  "AAf++IIABH2hCP/6hwACHv/0hAACP//iiAAHATWK3////oKCAAYe//MACP+AhgATATfP//+RAG//gAAAf++QAACP/3CCAAYB3/sAB//5hAADBP/+EIsABAHP",
  "/l2QgwADB///44wAAwLv/iCCAAIK//iNAAoI//vvowAABP/+QI0ABz//4gAAB/+QigACr/9wiwACB//6hQAJ3/8w3CAAAAf++IQAAgf/+ocAAh7/9IQAAj//",
  "4ogAAAeD/wH+goMABo//kAAE//WFAAEFnYL/D8QAAG/8MAAAf++QAACPxxCDAAVf0QAH//mEAAME//4QiwAFCf/TBPoQggADf//+QIwAAgv/9oMAAwLv/5CM",
  "AApP/8Bv/mAAAL//5I0ACL//cAAAAc/7EIkAA6//cBCKAAIH//qFAAPf/zqxggACB/74hAACB//6hwACHv/0hAACP//iiAAFAu////1xgwAIA//9EAAA3/5A",
  "hAAACIL/AOeCAAEmQIIABX/vkAAAEoUABQxwAAf/+YQAAwT//hCLAAt/+hAAf9UAAAj//+SNAAKP/4CEAAN///oQigAMAd/9IAz/+AAALv//YIsAAgf/+4MA",
  "Ak//1IkAAq//YIsAAgb/+oUAAt//RIMAAgf++IQAAgf/+ocAAh7/9IQAAj//4okAA6///GGEAAIc//SCAAJ//+SEAAQB3//6IIcAAn/vkIgABQIQAAf/+YQA",
  "AwT//hCKAAwG/nAAAAj/tQK///wwjAACBv/6hQADHP//xIoADQv/4wAF//9gAAb///kQigACT//RgwADCP//gYgAAq//lItVAkn/+oUAAt//QIMAAgj/94QA",
  "Agf/+ocAAh7/9IQAAj//4okAAk/7UIUAAp//cIIAAy7//lCEAAJ//ECIAAJ/75CLAAIH//mEAAME//4QigABf7ODAAWP/87//5GNAAJf/5CFAAQD7///gYkA",
  "DZ/9MAAAz//iAACv///EiQADA+/9IIQAA7///VCHAAKv//6L/wLv//qFAALf/0CCAAMBBtphgwADAQj/+ocAAh7/9IQAAj//4oIAAQpghAABDHCFAAIH//iD",
  "AAQI///5EIMAAR6giQACf++QiwACB//5hAAHBP/+EAAAByCFAAEFxYQAAAaC/wH5EIwAAgTv+IcABF////xQhwACCP/SggAFb//3AAAdgv8AkogAAj3/0oUA",
  "BBz///xQhgACr/9xixECF//6hQAC3/8wiwACB//6hwACHv/0hAACP//iggABj/iEAAABhgACf/9wgwAEAe///8WDAAEEIIkAAn/vkIsAAgf/+YQABwX//hAA",
  "AG/ThQAAAYUAAEqC/wT+64ZBEIkAAl7+YIcAAAeC/wH7QIYAAp/7EIIACi7/+QAAAu////1xhgADBN/6EIUABQHP///9coUAAq//YIsAAgb/+oUAAt//qIuI",
  "Aoz/+ocAAh7/9IQACD//4QAABf7/oYoAAgj/1YUAAG+C/wDCjgACf++QiwACB//5hAAIA//+AAAD7/5AiQAEAVv//92D/wX+3KmHZhCEAAIH/7OJAACPgv8B",
  "/GCEAAIa/3CDAAIM//eCAAA+gv8B/mCFAAJv/mCHAAAbgv8C/rcggwACr/9wiwACB//6hQAC3//si8wCzv/6hwADHv/zjIPMCd///czMz////iCIAAMBr/og",
  "hQAECv//+2GOAAJ/75CLAAMH//kBg4gIiv//mIiN///2iAAGFJ3//qURbIb/AfgQgwACAa/nigAAB4L/AftggwACAs/EhAACBu/SggAFA9///+lQhAACK/+i",
  "iQAAn4L/AfxQgwACr+9wiwACB//6hQACz/9AiwACB/76hwADHv/zWYOZBYiIiZmZmIKIACCIAAJN/FCGAAMBz/+QjwACf++QiwAEB/76AK2DzAG7u4LMAru7",
  "uIYABQJp7//qYoIAAUnfg/8B/jCEAAJe+SCLAANu//5QhAABb+eGAAEkEIMAAyz//TCEAAIY/6OKAAQF3//9QIQAAq//UIsAAgf+koUAAt//MIsAAgj/+YcA",
  "Ah7/85YAAhn9YYgAAhz9EI8AAo//gIsAAgj/+JIABhNp3//adBCEAAUUi+////eEAAIr+jCMAAIDz/eEAAIr+SCMAAIBn/SEAAIY7pOMAAIp//WFAAGetowA",
  "AQIxhgABzrWMAAIH62GHAAId6lCVAAIG3WGJAAEBuZAAAn7HEIsAAgfscJEABGrN25dCiQADFHnO4YMAAgTaMI4AAQjRgwACA9owjgABBrCDAAIE22GOAAE6",
  "0IUAABGWAAARjgAAEIgAAQEQlgABBlCLAAACkAAAAY4AABCSAAEzIY4AAQEggwABASCQAAAQgwABATCVAAECIJAAABD/AP8A/wD/AP8A/wD/AP8A/wDUAAAQ",
  "/wDWAAMEdUMgkwACrrcgjwABdSCGAAECEIsAAgaEIKEAARRgjgABaXSVAAKspzCVAAARlgACdlMhqwADCP//0pMAAi7/6I4AAwH//bSFAAMM7btQiQADDP/u",
  "cIkAAQS5kgADJYvv+Y4AAi7/xpQAAz7/+RCUAAPNypgQkgADAf//+Y0AAEGNAABmjQADB/78IIQAABCNAAME//+QjQADA//+coUAAw3/+zCJAAMM//ggiAAD",
  "Bb//sY4AAhNYrYP/AJCNAAMD//+QkwADBP//kJQAAt//55MAAwHv/3CMAAIB7YOLEQIV/5GMAAIH//qEAAIByxCNAAKf//KEAAEIcIYAAgX/+oYAAg3/8YoA",
  "Ah7/4IgABTjf///9IIoAAxNXm++F/wD4jgACn//1jQAAIoUAAq//4ZQAAt/vcJMAAwHv/0CMAAEB347/AfwwiwACB//6hAACCv/TjQACL//zhAACX/kQhQAC",
  "CP74hgACDf/zigACL//AggAFFhAAAAJ7g/8B3tKGAAQSNXm974f/AuzfgI0AAj//+o0AAHmFAAI//8CEAAEHwY0AAt//cJMAAwHv/0CMAAMB3//JiqoDrf//",
  "sIMAhxECF//7hBEDf//+UIwAAgr/kIMAAwPv77KFAAIL//WGAAIN//KKAAJP/5CCAAsv6DFIz////sljESGDAAMBir3vg/8K/u3cuph3ViEQFECGAABJhQAC",
  "Df/6hAABA4CGAACNhQACG/1AhAACX/sQjAAC3/9wkwADAe//QIwAAwHf/zCKAAMJ//gQgwABf++F/wPv///+hv8A9YIAAAOCzAHLu4PMAc3/hMwEz////jCE",
  "AAId/+KGAAUN//IAAGGHAAJv/3CCAAcu//7/7Kh1MYcAAQFmglUERENEERGDAAEdkokAAF6FAAIJ/+OEAAEd+YYAAM+G7gH+3oTuAv//sIwAAt//cI8AAAGC",
  "AAMB7/9AjAADAd//QIoAAgn/9YQAACWGVQJK//2FVQJEREGCAAABgogC3//IjIgBdyCEAAI//8CGAAYd//MBBvwghgACj/9AggADL//EIY0AABSDAAE9g4QA",
  "Ao/+gogAAK+FiAKJ78eEiALP/4CEAAIG/8uMuwP///sQiwAC3/9wjwAKPpQAAAHv/0AAGUCJAAMB3/9AigACCf/1jAACB//6jwACn+9wkwAEb/+QAAKEAAYM",
  "//EAT//ThgAIr/4QAFUAL/+gjgAHHPpAAAAK/6KCAAQB7//9QIYAAASQ/wD4hAACTv4QjAAC7/+VjAAC3/9wjwALf//HIAHv/0AAB/tQiAADAd//QYoRAhn/",
  "9YwAAgf/+oQAAGGJAAOf74AQkgAGj/9AAF6AGIKIB47/+Yjv//9gggALAREB3/wRFP9gL/+gjgAPAu/5EAAC7/0gAAAI//+CEIYABD3/cjIjgjMAMoIigzMD",
  "7//9MIIAAgf//YoABAFAA//3jQAC3/9wjwAMv//8UAHv/0AAAG/7QIcAAgHf/4L+C+///u7e7////v//9owAAgf/+4MAAhn8IIgAAp/vcJAAFASHiN//mIjv",
  "+Qrc3d3f//3Ny7u8kIIAAQn+hf8D9y//oI8ADG//wQAAj+/BAAAu//mHAAUG7/9AAxCCAAMCdlMhggADA///UIMAAp//+ooABAn3Bf5QjQAC3/9wjgAOAv//",
  "sAAB7/9AAAAI//gQhgALAd//hFVclEVVfrdUglUCXP/khQABBe2E3QLe//+D3QLv/+WIAAKf73CQAAAGh/8AsYIAAg3/8ocACwWqrP/8qq7//47/oIYAAKiH",
  "AAwL//kAAD//9gAAr/+QhwAMn///IBr8lAAABv//54IAAgf/9YMAAwL///OKAANv/4iyiQAAQoMABN//cAARjAAIBv//QAAB7/9AggACr//ChgALAd//MAAv",
  "6TAAX/7GggACBZsghQABAryEzAK9//+DzAPP//9AhwACn+9wiAABAlCGAAgzJ//6Myf//pKCAAIN//KJAAkG//QADP/0P/+ghQACCP+RhgALBP/+IAAM//kA",
  "BP/3hwANBP///AAAr/+zAAX//1CCAAIK/UCDAAQB3/9weIOICXh3eIiIif///jCIAAIB7qWCAAXf/3AALGCLAAgM//oAAAHv/0CCAAMc//0whQALAd//QACv",
  "//gAn/+TgwABf6KMAAIH//uDAAMv//UQhwADn++AEIcAAQv4hwAGB//1AAX/+YMAAg3/8okACQn/4gAd/9Av/9WEVQRUf//8IIYACt//MAAK//cAHf5ghwAN",
  "Bf//9QAAG//+QAX//zCCAAEfwoUABymUAJ3MzM3Ogv+CzIK7AFCIAAwE///ZIADf/3AABfswigAIP//zAAAB7/9AggADA+//4oUACwHf/0AD//syAd/7AIIR",
  "Axb//TCLAAIH//qDAAIv/+CIAAKv73CIAAKf/7GGAAYL/+IAB/73gwACDf/yiQAKDP/AAB7/sC///++D/wT+/u7vcIYAC5/9EAAG78EAn8MAaIYADQHP/4AA",
  "AALf/9EF//8wggABKBCMAAM9//+hjwAMCP//2BAA3/9wAAB/94oACJ//kAAAAe//QIMAA2///BCEAAgB3/9AC//BAAWC/wDvhP8A4oUAAAKDAAMBB//7gwAC",
  "L//hhwADCP//uIeIBIr///5AhQAGHv/AAAn/9YMABg3/8gAAAWCFAAke/5AAP/+QL/+xiBGHAAEpo4IABzQQBfkQFv+QhgABF4SDAAZP//IG//8wkAADBe//",
  "+IQAAQK2iQANDP//UAAA3/9wAAAL/7GIAAkB7/0QAAAB7/9AgwADC///gIQACgHv/0B/+xAACv+lg1UDVERUQIUAAgzGEIIAAgb/+oMAAh7/4YcABxr///zM",
  "zM3chMyCuwBghQAGT/+AAAv/84MABx3/8wAACvoQhAAJP/9gAF//cD//oI4AAgrd3IPdCNzd3/3d3//6EIsABgr/0Qb//yCQAAOP//xAhAACTf+AiAACP//8",
  "ggAI3/9wAAAC7/0ghwACB//1ggADAe//QIMAAwLv/+KEAAkB7/8i/5IgAC79hAABCYCHAAIe/9iCiAKL//2DiAKf/+GIAAU6/1AAARCPAAZ//0AADf/ggwAH",
  "DP/xAAB/78KEAAlv/zAAf/9QP/+gjgABB8uGzALLvL2C/wCxhwAKAlIAAAKJIAb//iCPAAM7///0hAAEBv//+yCHAAJ///WCAALf/3CCAAJv/9KHAAId/6CC",
  "AAMB7/9AhAACj//2hAAKAe/+XdUK+UCP/raDVQKv+yCGAAA/jf8A8YkABVYAAAvoQI4ABr/+EAAe/7WDiAiO//mIif///kCDAAmf/hAAn/8gP/+gmQAELP//",
  "xkCHAAMCz9lQggADB//+EI4ABQbv/6OeQIIABQGv///+sYcAAs//sIIAAt//cIIAAwv//SCGAAJ//RCCAAMB7/9AhAACHf/4hAAIAe/+eBAu//vvh/8A0oYA",
  "CF//4yMzMyn/+4IzAzJP/8CMAANP//2SjAAQAe/6AAA//4bczMzN///+zMyCuwBggwAJz/sAAL/9AD//oJgAAwTv/7WKAAkc//xAAAAH//4QjQAGA7//pACf",
  "44IABU3///tQEIYAAwT//zCCAALf/3CCAAMD///BhQACAd/0gwALAe//QAAAARAACP/3hAAKAe/+EAB//4z27/iDEQKf/2CGAAJ//7CCAAIH//mDAAIalRCM",
  "AAPP//uChQABA4CEAAcE//cAAG//YIIAAwb///uIAAsB7/gAAe/6AD//khCEAAEJUJAAAn/+pIsACAHf//UAAAj//I0ADgGP/pMACP/9IAAZ///pQIgAAgr/",
  "+YMAAt//cIMAAp//+IUAAgj/cIMACwHv/0AAAAnVAALPwoQACgL//hAB3/s9Mf/3gwACn/8whgAJr/+QEAABCf/5AZEAAwf//8CGAAId+yCDAAcI//MAAJ//",
  "MIIAAAyC/wBAhwAMBP/0AAP/9wBP/4npQYMRAY/3jwACGvxyjQAHPv/+IAAK//uMAA4BfvthAACP//+wBd/+thCJAAIu/9GDAALf/3CDAAMu//8whAABLvmE",
  "AAsB7/9AAAAv/8UAAhCEAAsD//0QBv/REQLv/s2CzALv/0CGAALf/0CCAAIJ//aFAAErUIoAAy7//iCGAAKv79ODAAYM/8AAAM/9gwAEP///7rCHAAoH/+EA",
  "Bv/0AE//eIf/AKKLAAQBupjsMI4ABwb//2AAC//5hAAAEYUABgGNxyAAAAmC/wP4v/1iiwACj/9AgwAC3/9wgwADCf//sIQAAa+ghAAJAe//QAAAr///sYYA",
  "CgP//AAd/9YAAu/8g4gCz/8whQADOP//mIKIAo3/+4WIAt/6IIIAAASEuwO63//+g7sDuqqqrIL/AGCCAAY//3AAAv/5gwAEr///6vOHAAwL/7AACv/RAF//",
  "eP/6g6oC///4iwADAf//soQAAQMwiQAGz/9QAA3/94QAAawghAABAWKCAAgCv//8bv+lPhCKAAIB7/iEAALf/3CDAAMC///zgwACBfsQhAAJAe//QAAF///k",
  "IIYACgT/+gB//+cAAu/3gwACj/8whQAATpD/AMGCAAADg5kFmp3//8ipgpkHnv//2ZmZiVCCAAZ//1AABv/1ggAFAu///+b7hwAMHv+AAB3/kABv/1j/4IMA",
  "At/+MIsAAwHv/iCEAAEc5IkABk76EAAv//WDAAIG/9SJAAhN//6BDf9QDLCKAAII/7CEAALf/3CEAAKv//iDAAEvoIUACAHv/1AAHf//YIcACgX/+QLv/6AA",
  "Au/4gxECn/8whQACAb/4gxEDT//4AYMRAxP/+iCIAAMM//4ggwADHv/+EIYABgXf6lAK/+GCAAAJgv8C889QhgAMA7/oMD//QAB//0n/4YIAAgHf/Y0AAu/+",
  "EIQAAp//YIgABgEgAABv/+GDAAM+/v5QhwAJB+//ogBv/8AG9ooAAi79EIQAAt//cIQAAl//+oIAAQHJhgAHAe//QACf//uIABEG//YL//+gAALv/u////7/",
  "/0CGAAEIoIMAAn//3IQAAgT/+IkAAp//9YQAAq//94gABRr//I7/kIIABj//3f/xj9GHAAsH//iv/QAAn/8p/+GDAALf/RCCAAABiFUC7/9lg1UDSP//+IMA",
  "ACyHzALv//yDzIL/APeGAAsDv/+jAATv//MB7jCJAAGv4oUAAt//cIQAAh3//IIAAQJQhgAHAf/nAAX//9GIABEI//Nvnv+gAAL//GVFVVXP7CCMAAO//2xg",
  "ggADAQj/9ogAAwT//4CDAAME///AiQAEbv///jCCAAa//0z/8j/6iAAKXv//9wAAr/0J/+GDAAHf/YMAAgHf74X/A+////6D/wDvgu4AMIIAAAeGiAOJ//+o",
  "g4iChwB0hgALf/6TAABO///3AH/jiAACBf4whQAC3/9whAACCv/7jAAGhyAAPv//QIgAEAn/5vYO/6AAAc3/2mAAAD1gjAAEA//+GNCDAAIM//OIAAMd//wQ",
  "gwADHf//MIkADwPf//4gAAAF//gN//IM/3CHAAoE7//0AADP+wn/4YMAAd/9hAAAAYYRAxLv/zGGEQAQiwACBf/9jgANXf1yAAAF7///+wAe/kCHAAEe04YA",
  "At//cIQAAgf/+I4AAwLf//aJABAL/7VAHv+gAAAK//pRERF/04wACwn/+AT4AAWpd6//0YgAAp//0YQAAq//94sADiz//9IAAB3/sA3/8wb/9YgACU///UAB",
  "7/cK/+GDAAHf/YwAAwHv/yCTAAMe//wxiwADAWzqQIIAAG+C/wT9AAb/9oYAAgHMIIYAAt//cIQAAgK+sY4AAy3//3CJABEe/4AAHv+gAAA////v//7//lCL",
  "AAc//+IAz2ABSoL/AICHAAQH//+jMYIAAwj//5CLAA8K///9EACf/RAN//IB7/9QhwAJL///4wT/8wn/4YMAAd/9jAADAe//IJMABZ//2/63QYkAAgalEIIA",
  "Cgn//9Xf/iAAv/+ihQABB6CHAALf/3CFAAABjgADAt//94oAET//QAAe/6AAAL/9mqqqr//+sYsAC8//YABf9wAAf+/9EIcACgV5zv//26hkn//6jAAAT4L/",
  "C4AF/+IADf/yAH//9YcACa////0H/8AJ/+GDAAHf/YwAAwHv/yCSAAcF//9AXP/9lI0ADAPP//kg3/8wAC7//nGEAAABiAAC3/9wlQADPf//cIoACl/9AAAe",
  "/6AABv/6ggACX//SiwALCP/5AAAL/6IAP/+zigACAljPhP8A0owAEM/2v//ALv4wAA3/8gAe//9whQAKA/+3//9p/3AJ/+GCAAIB3/2MAAMB7/8gkgAITv/2",
  "AABt///GjAANbv/7QAHv/zAABP///XGNAALf/3CUAAMG7//liwAQj/cAAB7/oAAu+z6hAATv/jCLAAp//7EAAALv/WAHY40AAgJYz4L/Av63MIkAEgf/kC7/",
  "oM/kAAAN//IABv//+iCEAAoL/iCv763+IAn/4YMAAd/9jAADAe//IJEACgTv/2AAAAKv///EigAQO//8UAAC//8wAABf///+lRCLAALf/3CTAAQBn//8MIsA",
  "D8/iAAAe/6ABz5EF/EBO/+SLAAMH//sQggADX//8YI8AAQGfhP8B/YOIABI++wADqin9MAAADf/yAAC////BhAAKb/UAHv+++AAJ/+CDAAHf/YwAAwHv/yCR",
  "AAJu/+WDAAQG7///kIgAESj/+1AAAAX//yAAAAXv///8MIsAAt//cJMAA13//5GLABAC/5AAAB7/sBzlAAB/++/8MIoAAwGf/5CDAAUG///+lRCMAAUBfv//",
  "mM+D/wC1hgACAc/BggABj8KCAAgN//IAAC7/+SCDAAsD73AAA4Wv4gAJ//2CzALN//2NAALv/yCQAAMq//oghAADPP//+ocAAxjv6UCCAAMK//0QggADPf//",
  "YIcABwRkMhES7/9wkgADS///tIwAEAf+IAAAHv+waRAAAAn///YQigACTP/VhQAAXoL/AupzEIkABwON//6jAASeg/8As4UABwr7EAAACfkQggAHDf/yAAAF",
  "/4CEAAEc94IABgHvYAAJ//mDiAHv/YkABjmZdmj//iCPAAMX7/xQhQAEAa///5CFAAo577YQApmGZY//+oMAAgGf+IgABwSK7/7u//9wkQADSv//xY0AAQv3",
  "ggACHv+ggwAAbYL/BOynUyEQhQADKv/XEIUAAQO/g/8B6hCHAAQmv//8coIAAQFsgv8B/jCEAAGfkYIAAa9ggwACDf/yggABbRCEAAG/cIIABgj6AAAJ/+CD",
  "AAHf/YkAAQJZgv8B/hCOAAMX3/tQhwADCP//84QAAkrbcoIAATfPgv8A9YQAAQXCigABF++C/wBAjwAEAmz//qWOAAE/wIIACR7/oAAAAWz/yK+D/wH+cIQA",
  "Azr/1xCHAAUG3////nKGAAUUjP/+tzCFAABLgv8A0YMAAQv2ggABCrKEAAIN//KCAAAChAABC+WDAAYvwQAACf/hggACAd/9iwADLf//+o4AAzn/2DCJAAKP",
  "//iEAAFFEIQAAAaC/wDBkgAEPv///RCOAAQWv//rco8AAa4gggAKHv+wAAOO/qQABK+C/wD1gwADAnz+lIoAAxbP//SEAAYBNpz//adBiAADS///8YIAAgPM",
  "MIIAAASFAAIN/+KHAAICzCCDAAa9IAAACf/hgwAB3/2LAAMF///jjAADA4z9hIsAAgn/94wAA7///SCSAAMJ///TjQAFE3z//JYgjwABA/SDAAYe/6FIz+pR",
  "ggAEA3z//4CCAAMErLhAjAACBJ2wgwAFA6zLqGQQiwACW+1gggABB3CKAAIM6jCHAAEIgIMAAQTCggACCetAgwABzZOLAAMB/+owiwADA7ymII0AAZ6xjAAC",
  "fspxkwADBf22EIwABAjNynQQkQABBlCDAAQd2Cq5c4YAAjatMIIAAQNBjwABASCDAAEBIZAAABCQAAEBEI4AAQEQggABARCEAAARjQABUxCMAAECII8AAAGN",
  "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",
  "VQN////3hAASv/4QAAAe/7AK//IADf/hAACfUIUAAn/vkIIAAgv/94MAAn//sIcAAFeCiAyHdlQQADZ3dmd3d2QghAASB//zAH//UAC//hAAHv/hAAX/+IUA",
  "Bn//UAAe/9CHAAIe//aDAAsD7/4R7/4QAABv/6CDAAMB7/8whgAHAe/+EAAB7/6FqgOp3//5gwAHCv/hERF///KCEQYM/+AAAO/8hwAAz4T/CtII/vcADDAA",
  "AAhQhAAAv4XuBe///+///4XuAe0ggwASv/4QAAAe/7AN/9AAHv/AAAT/9YUAAn/vkIIAAgv/94MAAn//sIoACQa5h1AAAAa5h2CIABIH//MAf/9QAL/+EAAe",
  "/+EABf/4hQAGf/9QAC//wIcAAg7/9oMACwf/+ALv/hAAAG//oIMAAwHv/zCGAAcB7/4AFoHv/YYAAo//cIMABwr/4QAAr//yggAHDP/hAAHv/BCGABDf/VRH",
  "//2TCP74AAtwAAA/+IQAAAGFEQUd//Ya/viFEQAQhAABv/6CAA4O/7Fv/9VEj/+0RE3//2CEAAJ/75CCAAIL//eDAAJ//7CKAAkJ//1QAAAJ//9wiAASB//z",
  "AI//QAC//hAAHv/hAAX/+IUACX//UAAv/7AAbc2D3QPc3//2gwALA9+hAu/+EAAAb/+ghAAC7/8whgARAe/+avxB7/0QAARDERAAj/9QgwARCv/hAAHv//1A",
  "AAAN/+EAAe/8hgASAd/7AAP/+QAH/vcBCbAAAM//s4oABS//8wr/+IsADb//mIiIn/+2///+7v//hO4AsIQAAn/vkIIAAgv/94MAAn//sIoAAgn+94IABgj+",
  "+gAAbCCFABIH//MAj/9AAL/+EAAe/+EABf/4hQAIf/9QAD//oAA4hYgCn//2hAAKEgAB7/4QAABv//yDzAPN//8whgARAe///3AB7/0AAB3/7mAAj/9ggwAR",
  "Cv/hAAT//+75AAAN/+EAAe/8hgASAe/6AAX/+QEH/vcBB+EAB///2ooABU//0Qr/+IsADr//3MzM3//ATP+BEa//QYMRhQACf++QggACC//3gwACf/+wigAC",
  "CP73ggAGCP/6AAPv5YUAEgf/8wCP/0AAv/4QAB7/4QAF//iFAAZ//1AAT/+QhwACDv/2hgAIAe/+EAAAb//Yg4gDif//MIUAEgJr//+zAAHv/QAAHf/4AACP",
  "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",
  "/lAAAAK////TgwADn///74X/Ad/AggACAe/8hQAIDPJKl3z//hAGgv8E/UAAAByC/wCghAACGf+AhAAACYj/AGCCAAMB3/9ggwACG/1QggAGHf/oiIv9QIoA",
  "AAeK/wAwhAAEAq//+2GHAANN///3hQACAu5AhwACHv/higACb/oQigACHv/1hgADAe/+EIoRA0///kCCAAQUr////YMAAk3/ooMABAj///0QggACKf/2g1UE",
  "VEVI/iCCAAIB7/yFAAg/kBW////6AASC/wCRggAEA+//+SCDAAICz9SFAAIG//+D7oL/AECDAAFv9IMAAgLPooMAAA2E/wDAigABAc+I/wD6hAAEAY7/2UCI",
  "AAQBv//+EIQAAQ3kiAACHv/hiQACB/5wiwACHv/2hgAFAe/+EL/vi/8A84MAAwf///qCAAI6/7SFAANv//9wgwABTICFAAEM5IMAAgHv/IUAC54QAAf///MA",
  "AL//1YQAAk7/kIQAAm/4EIUAAQG/hv8A14QAAQxQgwABXuaEAAALhP8AkIsAARethO4D7dyoUIMABAKP/ZUQigADCv//EIMAAgG8IIgAAh7/4YgAAgK/o4wA",
  "Ah7/44YABAH//hA1iVUDVEREQYQAB9//9AAAW/6ThgADBO/voIsAAa4wgwACAe/9hAAMAeUAAAL//mAAAE/5EIQAAgT+EIMAAiv6IIcAAQNng3cCdlMQiQAC",
  "GegQhAAGBM7//+7IEI0AhRGGAAKNuDCNAAGO1oQAAQaQiQACHetAiAABfrSNAAId2CCGAAIB7qSUAAa//EACnNlAiAACT/9gigABA8KEAAIB3rSEAAYHgAAA",
  "AdyTggABC4CGAABGgwACA9owmgACAakghgADAiIiIZwAADGPAAABkQABARCJAABkjgAAAYkAABGVAARGIAACc4oAAQSFkwAAEYUAAAGDAAAQgwAAAYwAAQEg",
  "nAAAEP8A/wD/AP8A/wD/AP8A/wD/AP8A/wCKAAAB5QAAEIwAAQaClgADAqh2Uo4AAkhlQ7EAAjyWMY0AAAGHAAIFyECLAAETEIUAAXgglgAAEYUAAQgwhwAB",
  "AyCIAAEDkZcAAQbUjAADDf/IQZQAAwT//+WOAAKP//qJAAAUiAADfbqIIIMAAwK6h2ORAANf//6xjAACCOuDhgACv/sgigACLOtygwADAd/qUYsAAQMggwAG",
  "ClAAAI1yEIMAAX/mhwACCvtihxECLf1AlgACPv9wiwADP///w5QAAwP//jCOAAJ/74CIAAIBv4CHAAOP//sggwADA///1JEAA4//+kCEAAAQhwACr/+zhQAC",
  "Pv/SigADAt/+gIIAAwT///qLAAII+UGCEQav9wAAf//tgt0D3v//kYYAAAmL/wH3EIYAhEQGRWZlRERmZoJEA9//+RCKAAKP//mVAAMD//4gjgAIf/9gAd7u",
  "7d3eg+4C//swhgACf++QhAADA//+EJEAAq//84QAAQbVhwADC//+QIQAAgr++YIAAQEwhgACPv/6ggAHCf/+MAAACVCHAAAIhv8EkQB/79yDzAL///qGAAMJ",
  "/vyahaoEqc///1CGAADOg+4N7///7u7//+7u7/7u72CKAALf//OGAABHjQADA///II4ACH//YABoiI7/+YKIA4z//8GGAAJ//5CEAAMD//4QkQAC3//QhAAC",
  "Tv+AhgADAd//0YQAAgb/+4IAAQnlhgANBv//YAAALv/4AAABr/aHAAwI/vyaqqr///cAj+9wgwAC3/+ChgACCf73hwACX//jhwCEEQkY/vgSEu/+IREQghGK",
  "AAME//+whQACAt+hjAADA///IIIAAQJwiQACf/9gggACDf/hggADC//4EIYAAn/vkIQAAwP//hCJAAABhVUDR///xYRVA+//+yCGAAJf//SEAAIC7/aCAAJf",
  "/3CGAAe//6AAAH///oLuAv//gIYAAgj/9oIABu/+QAB/73CDAALf/yCGAAIJ/viHAAJv/8CIAAAxggAKB/73AADv/hAABRCMAAMK//4ghQADC/78MIsAAwT/",
  "/yCCAAIL+yCIAAJ//2CCAAId/+KCAAI//+GHAAJ/75CEAAMD//4QiQACAe/vg/8A74b/BO/u7u9whgADDP/zRYRVCK61VneI7//5EIUADV//kAAB3//Lu7u+",
  "///5hgAMCP/2AAAB7/4AAH/vcIMAAt//MIYAAgn++IcAAm//wIgAD26BAAAI/vcAAe/+EABP2DCEAAAChYgCj//+hogDv///9osAAwL//hCCAAKP79SIAAh/",
  "/2ABAAAd/+GCAAJ//5CHAAJ/75CEAAMD//4QigCFEQMb//4hhxGHAAUE3oCv7/+C/gTu7u///4LuAECFAAYZ2hEQBv/7ggADDf/+U4YADAj/9gAAAe/+EAB/",
  "73CDAALf/zCGAAIJ/veHAAJf/8CIABAM/VAAB/73AAHv/hAAn//8QIMAAgHNzYLdBMz///zNhN0Ezcu7u8iEAAADhYgGiv//mIiIioL/AHCHAAiP/3ALoAAd",
  "/+GCAALP/0CHAAJ/75CEAAMD//4QkAACHv/7kQAFEQABERHDgxECP//8ghGHAAUQCkAd/+KCAAJf/+OHAAwI//YAAAHv/hAAf+9wgwAC3/8whgADCf/6RYVV",
  "A1Sf/8CIABAE//YAB/73AAHv/hAB3//YMIkAAwHv/5CPAAADhcwCzf//g8wDu7urgIcADX//YH/7EB3/4QAABP/8iAACf++QhAADA//+EIIAABSMAAJv//WE",
  "AAFcMIsABAQQAACbgwACn//2iwAEPRB//0CCAAK//kCHAAwI//YAAAHv/hAAf+9wgwAC3/8whgADCf//74X/A/7//8CJAA7P/0AI/vcAAe/+EAX//SCKAAMI",
  "//4QlgADA///EIoAAAGCVQ2//5X//8IO/+EAAAn/94gAAn/vkIQAAwP//hCCAAG/YIsAAr//0IMAAgLv5oUAAQExgwALLBAAAC9wAAAC///AhQABARCDAAOa",
  "Au/3ggACA//TiAATCP/2AAAB7/4QAH/vgBAAAAHf/zCGAAIJ/viHEQJv/8CJAA1//8AI/vcAAe/+EAv/44sAAi7/9pcAAwP//yCKAAMB3+/vgv8K7u72Dv/h",
  "AAAe/+KIAAJ/75CEAAgD//4QAAAK//aFAAACg1UDR///tINVA1z//5GEAAYC3sgwAACKggAHCfUAAAv//zCFAAkE7JUAAAHmCf+AggAFCvwgAAlwhQAMCP/2",
  "AAAB7/4QAH/vcIMAAt//MIYAAgn+94cAAl//wIkADT//8wj+9wAB7/4QP/0wiwACr/+whgAAEI8AAwP//yCLABARERX//3ERERAe/+EAAG//oIgAEX/vkAAA",
  "AgAAA//+EAAAr///cIQACAPu7///7///7oL/BP7/7u71hQAFLf/5EADVggAGAe9gAG//9ocACF//xAAF8T//UIIABk+hAACf+hCEAAwI//YAAAHv/hAAf//I",
  "g4gC7/8whgACCf73hwACb//AiQAMDf/0CP73AAHv/hCfwosAAwT//hCFAAECx48AAwP//yCNAAMH//9gggAJHv/yAADP/0AQM4YAEX/vkAAAHaEAA//+EAAK",
  "///81YUAgxECLv/5hxEAEIUABQPv/6AF4YMABV/5BO//kIcACAb//1AMsM///oLdBv/d3d7//9SEAAII//aCAAbv/hAAf//sgt0Dzf//MIYAAwn++AGFAAMQ",
  "b//AiQAPC//RCP73AAHv/gL7EAAGQIgAAwz/9QGFEQIb/6GOAAMD//8ghAAAFIcAAwr//2CCAAoe//YABP/7AAPtIIUAEX/vkAAAn/sQA//+EAG///5wAYkA",
  "An//4ocAAAOGAARv//QMsIMABAn/zf/6iQARr//gL1f//+d3d7//13d33//nhAAMCP/9vMzM//4QAH/vcIMAAt//MIYAAgn+94cAAl//wIkADwS7MAj+9wEB",
  "7/4FkAAAP/aIAAJ///6I/wH8MI0AAwT//yCEAAGPkYYAAw3//2CCAAoe//kAfv/7d33/04UAD3/vkAAE/+/BA//+ECz//5KKAAMB7/9whwABTqGFAAQL/vUv",
  "YIMABAGv//+giQARLv/yj49r/+AAAG//oAAAv/8whAAMCP/7iIiJ//4QAH/vcIMAAt//MIYAAgn//IeIAr//wIwABgf+9gAA3/6CAAMB3/+AhgADA////IaZ",
  "A5///9GNAAMD//4QgwADBf/8IIUACz///9YQAAAu//0AXYT/Af5AhAAOf//szM////0T//4D3/+jiwACCP/7hwADAt/8IIQABAX/0Z8ghAAEX///2EGIABEK",
  "/8HsdAv/4QAAf/+gAAC//yCEAAII//WCAAbv/hAAf+9wgwAC3/8whgAGCf/+//y8zYLdA9zv/9CFAAADhZkGjP/8iZn//4KZBIz///oQhQADHf//94YAAw7/",
  "+BCFAIczA0f//1KCMwQyXv//5IUAEm///8/VAAAv//8wAq+jM3///GCEAA1//8iIiHh3dgP//m7/o4YAAAKEVQJu//iEVQZUVVVc///lhQACRiHshAAAB4P/",
  "Av2nQoYAEQKIJfgAC//hAABv/6AAAL//IIQADAj/9gEAAe/+EACP73CDAALf/zCGAAUJ//zv64SEAAJv/7CFAAAChcwGy7u7zMy7u4LMBMu7u7oQhQADr///",
  "+IYAAh7/84YAAL6F7gDvgv8A/oPuBP///v4ghAARr///af+QAD//v4AABQAAf//AhQACf++AhAAEA////oOHAAoD7u////7//+7+74P/Bu/+/+7u7RCFAAEG",
  "94MABAO//oXPgv8D/tuYUIUADwv0AAv/4QAAf/+QAAC//yCEAAwI//YAAAHv/hAAj+9wgwAC3/8whgAGCf6u///7IIMAAkyWEKAABAf/uv/4hgACHv/0hgAA",
  "EoQiBjJf///+2SOFIgAhhAALAd///2L/+QBP/4zQgwACz/+AhQACf++QhAADA///YYkAgxEKB//6EREQAAERLnCDEQAQhgABDPOCAAYBf/+TABffg/8B/ECF",
  "AA8/4QAL/+EAAH/vkAAAv/8ghAAMCP/2AAAB7/4QAJ//YIMAAt//MIYABQNBj//8IIcAACCTAAEBMIkABG/7Gf74hgACHv/0jQAFn////m4QiwAABIL/B3Cv",
  "/1Bf/2j0ggADAv//MIUAAn/vkIQAAgP//o4ACj7/sQAGuYdgAAf2iwAHT9AAAAF+/pOCAAUWv///76CGAA+PkAAL/+EAAI/vgAAAv/8ghAAMCP/2AAAB7/4Q",
  "AJ//YIIAAwHf/zCHAAMF///BhwABBOqIAAIIlBCHAAEK9ogABQX/kAn++IYRAi7/9IwAAAOD/wEtwIsAAAiC/wdwT/+gb/9F+oIAAgf/+4YAAn/vkIQAAwP/",
  "/hCMAAwC3/wQAAj//nAAAM+jigAGr4AAAo78cYQABAJq7/8ghQAQAd9gAAv/4QAAj+9wAAC//yCEAAwI//YAAAHv/hAAr/9AgwAC3/8whwAHPv//hnh3d2aC",
  "dwNmfv+xhwACCv/Zh4gCr/+hhwAGT+YACf//74T/A/7///SMAAALg/8BFfiLABEd/r//YB3/wI//Mv8gAAAM//aGAAJ/75CEAAMD//4QjAAHHP+xAAAH/veC",
  "AAI+/pKIABAC71Amrbcmy6lwAAB9uYg1mIYAEAb+IAAL/+EAAJ//YAAAv/8ghAAMCP/2AAAB7/4QAL//dYNVAu//MIYAAQHfjP8B/TCGAAAKi/8B/TCFAAcG",
  "/DAACf/6RYVVAl7/9IwAB1///O//IN9gigARX/l//2AJ/3Cf/hDPkAAAT//RhgACf++QhAADA//+EIsAAgG/+YIACgf+9wAARAX//qUQhgAOCP4QaVEAB//9",
  "YAAAj//4iAARC/sAAAv/4QAAv/9AAAC//yEQgwAMCP/2AQAB7/4QAN///oL/A+///zCGABAb//pUS///lEf//8REj//8UIYAAwr/+COFMwQyn//pIIUABo9w",
  "AAAJ/veGAAIO//SLAAgB3//E//8gb/aKABGv4X//YAFlAL/8AI/iAAC//3CGAAJ/75CEAAMD//4QiwASG/7LhAAAB/73AAHfgF///9ljEIQAAR36gwACB/74",
  "ggACj++AiAART/cAAAv/4QAA3/8gAAC//xmwgwACCP/1ggAF7/4QAe/9hBEC3/8whQAQAb//cAAu//sACP//UABv/9CHAAIK//aHAAJ//6CFAAEHooIAAgn+",
  "+IYAAh7/9IsACQr//iP//yAM/2CIAAUC73CP/2CCAAnf+QA/+gAD//0QhgACf++QhAADA//+EIoADgLP1Av/xAAH/vcAB//9RoP/AHCEAAFv94MAAgf++IIA",
  "Ao/vgIgACq/0AAAL/+AAAf/9ggADv/5e+IMACwj/+4iIif/+EAP/+oQAAt//MIUAEBv/1AAB3//SAC7//AAAn/+whwACCv/3hwACf/+ghQAAAYMAAgn++IYA",
  "Ah7/9IsACW//9QT//yAE//eIABEI+wCP/2AAAAL/9gAM/1AL//aHAAJ/75CEAAMD//4QigASTvgQAc//YAf+9wAe//3BTf//1YUAAd/zgwACB/74ggACj++A",
  "hwALAv/hJVVd//ZVWP/8glUE3//v/3CCAAsI//7MzM3//hAG//aEAALf/zCEABEBv/gQAAn//jAAj//1AAC//5CHAAMK//cBhQADEI//oIoAAgn+94YAAg7/",
  "9IoACwPv/2AD//8gAJ//kIcAER7iAH//YAAABf/yAAb/0U//wIcAAn/vkIQAAwP//hCEAAAQgwATCPowAABP//MI/vcAn/+BAAKv/jCEAAIG/+GDAAIH/viC",
  "AAKP74CHAAMJ/8BfhO4D7////oXuALCCAAII//aCAAXv/hAJ//OEAALf/zCEABE9+zAAAH//5AAC7/+gAAHv/3CHAAIK//aHAAJ//6CKAAMJ//pFhVUCXv/0",
  "igAMHf/3AAP//yAAHf/8MIYAEZ9AAH//YAAACP/AAAHf+8/+MIcAAn/vkIQAAwP//hCEAACBggACBMpAggAIC/72B/74BP/EggABBcmEAANZjv/AgwACB/74",
  "ggACj++AhgAEaZ//oAGEEQMd/+fBhRGDAAsI//YAAAHv/hAd/8CEAALf/zCDABIH60AAAAX//kAAC//+IAAE//9AhwACCv/7hogDmM//oIoAAwn//++E/wP+",
  "///0igAMv/9wAAP//yAAA+//5oUAEQP2AAB//2AAAAv/cAAAf///94gAAn/vkIQAAwP//hCDAAECwYIAAQUwgwAHBf/RK//+reaEAAARhAADWv//oIMAAgj/",
  "94IAAo/vgIYAA2r//4CFAANP/7DXiQALCP/2AAAB/+cAT/9ghAAC3/8wgwABikCCAA1f/8MAAG//9AAAB//+EIcAAwr//byFzAPL3/+gigACCf74hhECLv/0",
  "iQAOCv/lAAAD//8gAABf//+zhAARCnAAAH//YAAALv8gAAAd//+QiAACf++QhAADA//+EIMAAQTQiQAHR2n///vP+3KKAAIu/7CDAAIJ//WCAAKP74CHAAI/",
  "/5CFAAS//1B/QIgAAgj+9oIABXYgAJ/9EIQAAt//MIMAABCCAA0F7/oQAAPv/3AAAAv/+4gAAgr/9ocAAn//oIoAAgn++IYAAh7/9IkAC5/9QAAAA///IAAA",
  "B4L/AKODAAACggAGf/9gAABv+oIAAwf//3CIAAJ/75CCAAUBaQP//hCDAAEI8IgACQFa/4j+9wn//qOJAAIK/+GDAAIM//KCAAKP74CHAAIM/8CEAAUE//sA",
  "HuSIAAII/8KEAAIC7/aFAALf/zCHAAdv/nAAABz/+IIAAi7/+IgAAgr/9ocAAn//oIoAAgn++IYAAh7/9IgAAgn/soIAAwP//yCCAAB/gv8BpBCFAAZ//2AA",
  "AL/0ggADLP//+IgAC3/vkAAAFq60A//+EIMAAQvxhwALA43/5gf++ABe//+iiAACCP/1gwACHv/AggACj++AhwACCv/yhAAGHf/jAAj+YIcAAQR0hQACCf/A",
  "hQAC3/8whgACB/+zggACv/+AggACf//0iAACCv/2hwACf/+gigACCf74hgACHv/0iAABn/eDAAMD//8gggAABoP/AICFAAp//2AAAu+wAAABz4L/AKKHAAt/",
  "74ACau/lAAP//hCDAAEe4YYADRW///swCP73AAPP//1AhwACCP75gwACX/9gggACj++AhwACCf/3hAAHr/9gAAHf+iCOAAI//jCEAAMB3/8whQACAa/VggAC",
  "Cv/2gwAC3//QiAACCv/3hwACf/+gigACCf74hgACHv/0hwACG/tAgwADA///IIMAA17//9SGAA9//2AACP8wAAAs/5T///1QhgALj/+2vv/4EAAD//8ggwAB",
  "b+GEAA8BOd///4ABCP73AAAa///1hwACB//9gwACv/0QggACj++AhwACCf/6gwACCP/3ggADX//nEI0AAc/1hgAC3/8whQACXucQggAJr/1SEAAACf//cIgA",
  "Agr/9ocAAn//oIoAAgn++IMABSMQAC7/9IYAAgTuYIQAAwP//yCDAAMCv/4ghgAQf/9gAC74AAAD3/cAX///+0CEAAEB34L/B/swAAAD///IgogDiu/7IIMA",
  "AAaC/wXEAAAH/veCAAOf//4ghgAICP//IAAABf/0gwACj++AhwACCv/9gwACj/9wggAECP//6UGLAAII/2CCAAZqqod4//8ghAACGtcQggAKK/+yCc3bqt//",
  "/iCIAAIK//mHRAKv/6CKAAIJ/viDAAVK3tzf//OFAAIBjpKFAAMD//8ghAABB+eHAAx//2AAj7AAAG/8QAAFgv8B+3GDAAAtgv8B/VCCAAEB74f/AKCEAAif",
  "//kRQhEI/veCAAMJ//+AhgAICf//MAAALf9wgwACj++AhwAIC//+EAAAGv/UhAAFn////adRiQABb/aDAAESWoL/Af4QhAABFRCCAAYE39YAABSvgv8A94kA",
  "Agr//4fuAv//oIoAAgn++IQAABeC/wDihQABBqKGAAMD//4ghQAAIYcACX//YAP9IAAq/nGCAABNgv8AsoMABB3///5xhAACv//+gu6C/wCAhAAICf1AApzt",
  "3//3gwACn/+ghgAHCv//QAABv/aEAAKP74CHAAgM//4QAAXf6BCEAAAHg/8AgYgAAgX9QIUAAz3///uKAAKP6BCCAAAIgv8AsIkAAgr+94cRAo/voIoAAgn+",
  "+IUAA1///7COAAMD//8gjgAIf+9wDOMAB/6CgwADAr//94QAAwP//6KFAAA8hv8B6RCFAAClggADTf//9IMAAgr+UIYABwz//yAALPxAhAACj++AhwAHHv/9",
  "AAO/6TCGAANM///kiQABf6KGAAMG///jiQACXegggwAEAv//+RCJAAIK//aHAAJ//6CKAAIJ//eFAAMN//wgjgADA//9EI4AB4//YJ9AF81xhQACBt+ghQAB",
  "f9SHAABGg3cCdlMQigADBP//sIQAADKHAAYL//sAB+1ghQACj/+AhwAGDf/3BK7HIIcAAwF9/4CIAAEIxIcAAwL/2SCIAAIJxxCEAAMBzbgwigACCetxhwAC",
  "fsggigACCOxxhQACCtphjwACA+2SjwAGfrYBxACaQIcAARgwhQABCkCaAAMB7scQjQAFA96iAapQhgACjsgghwAEBN6Aa3OKAAIBWjCIAAADiQAAMooAAAKV",
  "AAEBEIgAAAGNAAAQmgAAEJAAAAGzAAAxkAADEQAAEIcAAAGKAAIBABD/AP8A/wD/AP8A/wD/AP8A/wD/AMIAASEQ7gABIxCMAAABhgABA1KEAAEGg4cAAQEg",
  "kgABA3GPAAMEhlQhkQACAYsQlgACr9txjwABA5SHAAEacosAASIQnQADAQABIJAAAnqGII0AAj3rcosAAVwwhQADA9/HEIIAAwv/6iCFAAE845IAAi39YIoA",
  "ACCCAAMI///lkAADAX3/sYcAAQQgjAADG//9MI4AAwGv1xCFAANf/qYgiQADf+3KEJsAA01wBJCQAAM+//kQjAADA+/+cIkAAgLv5YYAAi7/1YIAAx7/1xCE",
  "AAMY//5AkAAEAt///EGIAAgD63MAAAf+/zCPAAUCff//+xCGAAFf04wAAwHf/9GEAAEBIIgAAgz/1IUAA6///6GJAAJ//9aCAABDhgABG0CEAAACgwAMcgAE",
  "ZmZn7/gBwQABYI0AAwPv/4CEAAAChwADT//4AIMRCBIiIhERLP//cIUAEgT//1AAAD//cAAAAiAABc////aEAAIDYxCIAAQt///+5YgACAb//9gQB//+EIwA",
  "AwbJiJ6C/wvfs0REVVVEREX//mCMAAJf//SEAAEL5IgAAwPv/2CDAAMC///SigACf++AggACr7YhgxECEs/3hAAHHrYQAAj9QAeE/wXBxgAI+hCNAAKP/9CE",
  "AAEdoYYABAj//0BehO4G7+7u7///9YYAEp//0QAAf/9AAAAG+2W////ZrCCDAAUDnO65ZBCEAAUE3///gRCIAAgJ///GAAf//hCMABII///9uodSEkS7vP//",
  "28u8///2jAACDP/RhAACj/9wiAACj//0gwADCP/+MIoAAn/vgIIAAJ+I/wCRgwASHv/t3e//9gFERDr//ZGdAE//5Y0AAh//kIQAAq/8IIYAA8/vcBSCRAhP",
  "//xERENERDGGAA8e//IAAK/+EAZABf///KhSiAAFN8//7JdBggADb///5YoACB3//yAAB//+EIwAAwf++BGFAAgB7/9AAAHv/0GCAAABiFUCSv+Ug1UER///",
  "+RCHAAId//yDAAId/+SLAAJ/74CCAAKf/8mDmQOb///3gwASHv/ru7///1AAAAr/9wBPQd/9l4QAiBECF8khgxEDF///5IYAAm//QIMAAi//+IwADQn/wAAA",
  "3/oAT+UF//YQiwALAmv///6nMBn///swigAIT//6AAAH//4QjAACB/72hgAHAu//MAAB7/6DAAIB3++E/wTu//3u74P/BO/u7u9ghwADB///MIIAAm/+QIsA",
  "An/vgIIAAp/vcIMAAwP//kCDABEe/6AADv/kUgAAHv/zAB7L/XGFAAO/7//uhP8D/u7v7oX/Af4ghQABGKWEAAJv//SMAAwBeCJVV//6Ru//dv/zjgAIJ8//",
  "//3v//6AiwAIj//0AAAH//4QgwAAEYcABQf/9gAAEIMACAP//hAAA//9EIMAAAGEEQQQGP/pQYIRAACEEYgAAwL//0CCAAHP5IIAAZwghwACf++AggACn++A",
  "gwACBP/+hAATHv+gAB7/wI/GAE//wAAK/WEAG0CDAAA1glUCRERFhFUCtkVUg0QAVIgAABSDAAKP/+GOAAoE7+///u/u7tj/9I8AAQSug/8A04wACN//wAAA",
  "B//+EIMAAa0whgAFB//2AAC4gwAHBP/9AAAE//yKAAgEz///+yAAAFiOAAzP/RAAAAX9MAAABf/ThwAIf++ABmAAn+9wgwADBP/+EIMAEx7/oAAe/9AL/8GP",
  "/2AABv0AAK/nhgADKphmMIMABgb8UASGUyCKAAB5gwACz/+ggwABBFCJAAMRG//RghECBf/0kAABAc+C/wHrYYoACQT//1AAAAf//hCCAAIH/+aGAAYH//YA",
  "AF/DggAHBv/6AAAF//uJAAoEv///6XUQACn/w40AATqjggABHMKCAAM+//5QhgAIf++AP/cAn+9wgwADBP/+EIMAFB7/oAAe/8AC7/vP/hAAAe+gCP//oYUA",
  "Dj//+0aFIQAAT//9OP//0oQAAQRigwAAxYIABAL//1AQggABLveDAAABgwAEA3Ae/5CCAAIF//SQAAE674P/Af1giQACCv/8ghEDGP/+IYIRA1///5GFABEH",
  "//YAAAv+QAAACP/3AAAH//mIAAwVv//+phAAAAbf//9whgAAn4nuAf/+gu6C/wD1gwCCEQiP74Hf/4Cf73CDAAME//4QgwALHv+gAB7/wACP///4ggAFn/Zv",
  "/qRBhQAOX//gBK/9liPv/7Un/vsQhAAGA+/IEAAE4IIAAgf//IQAAr//kIIADwjZUAAACZBf/3qYdAAF//SPAAQo7//obIL/AfxAiAAJLv//7///7////oX/",
  "APmFABEH//YAAAT/4wAADP/yAAAJ/veGAAUBWN/+uECCAAEFz4L/APeGAAA4hHcBZ3iKdwBzggAAA4LvhP8D9Y/vcIMAAwT//hCDAAse/6AAHv/AAC///+GC",
  "AAM///xyhwANb//hAAKO/+//+hAI//qGAAUu/9QAC6WCiAKN//yDiBaL///7IAAAAc/8QAAdMI/+P//UAAX/9IIAAUsQiQAGF9//1xAAXIL/APeIAAJ//7WC",
  "VQNK//9lglWCRABChQACB//2ggALz/0QAC//sAAADP/1hgAOT///65iJmqqq3////YIRiwABAXKQAAtFVUj//6VUREGf73CDAAME//4QgwALHv+xES7/wAAE",
  "j/9gggACC//0iAANb//hAAACj///sAEH//qGABAF//8wL1bczMzv//zM3+zczIK7ADCCABMd//YAbQDP+x7+IAAF//QAAAHfwogAAyff/7WDAABtgv8AkIcA",
  "At/+IIIAAgf//o0AEQf/9gAAAr//cAB//0AAAB7/84YAAR3+hP8A74L/AfpQjQAIC//HMQAACJYgiwADBv//gIIAAp/vcIMAAwP//hCDAAAehP8EwAAAj/uD",
  "AAME//5QhwACX//hggAHX///+RAH//qHAAS/75CPEIIABa//cAAH0YgAFAX//iDKA//3H/8gAAX/9BERGv/9MIYAAzn//YOEAAQBj///+IYAAgX/9oMAAwj/",
  "/hCMAAsH//YAFa/v/8AB3/qCAAJf/9GGAA0G///+yoVXzv//2DRBEIwACX////gAAAO//IOKAAMK//+AggACn//cg8wDzf/+EIMACh7/1VVe/8AAA//igwAD",
  "EJ//94cADT//4QAACP/q//+xCP/6hwADT/+g64IAAgP//IIAAe0giAATv/9S9gf/8x//IAAF///v/u///+GEAAQBbP/YQIYABAO///8ghQACDP+ggwADB//+",
  "EIwAEQf/9knf+Sz/4Qj/0nYhE9//oIYADgHaZCEAFs///pUQBN/JUYoABAT///kxggAEBu//xhCIAAMN//+AggACn//Ig4gDiv/+EIMACh7/oAAO/8AAC/9Q",
  "gwAEuh3//6KGAA0//+EAA8/oIE3/9wj/+ocAAwz+NPeCAAIL//OCAAFv1IgAE1//KPEL/9Au/yAABf/4VV//pFUwgwADFa78hIkAAwf//1CFAAJf/RCDAAMH",
  "//4QjAARHP/+//1ACv/QPv4wjf7v//9QhwAHIAAASv//2VGCAAMa//1xiQADPv//cIQAAzz//9aIAAk////WEAAAn+9wgwADAv/+EIMACR7/oAAe/8AAb/aD",
  "AAYG/6Xv//6ShQANP//hAZ/oIAAC3/0H//qHAAMBQgvzggACb/9wggACC/+AhwARB5QewC//kC7/IVAG//MADv9whAADScyWIIgABXowAEzsEIUAAc/jhAAD",
  "B//+EIwAAI+C/wyRAAb/Yd/kAABe///8iQAFFI3//ZUQhAADj//8MIcAAwLf/+WFAAQBn///socACn///8/WAACf74AQggADBP/+EIMAFB7/oAAe/8AD77RV",
  "VUREb//7n///s4UABD//4EylgwAEHPkH//qJAAY/wAAAA+/5gwADA+/8UIgAD29wf/8wHv8Y+AX/9AAe/4CEAARFIAAABIcABN/7UQAghQACBv9QhAADB//+",
  "EIwAAz7//8SCAAlDHPwwAAAH///jhwAFAVjf/aYghgADCP//5IcAAy3//DCGAAQH///9IIYACb///3b/sgCf73CDAAME//4QgwATHv+gAB7/0B32ju7v///+",
  "7u5o//eGAA1v/+JEESIjMzMjYxj/+okAD5+AAAAd/6AkMREAAG//+0CHAA/PWP/+ZX//r/+G//MAHv+AiAABC0CFAAQE///9QIYAAR32hQADB//+EIwAAwn/",
  "5xCCAAID74GCAAMF/+oghgASBr7//rh2eImZmqu8ze7u7//+IIUAAwLf/4GIAANf///RhQAKAu///4Df/SCf73CDAAME//4QgwANHv+gAB7/wd5AAREV//6C",
  "EQIAj7CFAAYB3///7u/ugv8E7u7v//qIABEB70AAAb/5AG/+6QAACP//+2GFAAID/iuG/wb6//MAHv+AiAABBrCFAAQL//+0EIYAAZ9QhQADB//+EIIAARkw",
  "hwACAv9QggACAY+jgwACAV1ghwAABYr/BuyoZCj//4CFAAIt/8SJAAME7//4hQAABoL/BoBf/7Cf73CDAAME//4QgwAHHv+gAB7/3LKCAAIF//6DAAEGQIYA",
  "DTr/5TMzNO//5TMzOf/6iAAKB/0QABr/cABv/6GCAACfgv8AkIQAEAn6AH/5Zq//hmZH//IAHv+AiAABAeWFAANP//8whgABBfWFAAQBCP/+EIIAAZ/miAAI",
  "WetyAAADpAARgwABf/iIAADPhP8E/uyodTGDAAKv76CEAAIE79eLAAJO//2FAAAKgv8GgAz/8p/vcIMAAwT//hCDAAYe/7AADv/lgwACBv/9jQAMS3AAAAT/",
  "/2AAAAbrgogACgz6AAHPxAAAb/9wggAECf//+jCEABAe9gAEYAB//xAAB//iAB7/gIkAAY4QhAACv//6hwABB0CGAAIH//6CAAMG/v+AhwACB///gt0Jze7u",
  "7d3d3v//socAB2/+7typdUIQhAAEBRAe/4CEAAJ/6CCKAARmBf/+EIQACi79r/+ABv71j++AgwADBP/+EIMABh7//czf/8CDAAIG//uCAAEFMIUAAQFRhAAC",
  "C//6hAABBKGHAApf9gBO+BAAAG//gIMAAm7/oIUAAW/zggALEI//MAEI/+EAHv+AiQABH6CDAAMF///iigAAOISICoz//5iIiJ////wghgACB//+g8wC///b",
  "gswD///9EIYAAhrtcokABF/CBKgQgwAEO9cQuCCIAAQD/5Bu94UACn/2f++AAv/xn+9wgwADA//+EIMABh7/2Iif/8CCAAMBB//7ggABP+SFAAMD/ZQQggAC",
  "P//RhAACPvwwhgARv/II+jAAIABv/3AAAAQwA88whQABz9CDAAp//yAACP/QAB7/gIkAAQj2gwADHf//cIoAACyEzALN//+CzADLgrsAMIYAAgf/+4MACL//",
  "QAAAAe//k4gAAd/9iYgC7/5QhQASZgAB7+pVVXd3VVZ3dkVd//wyIIUACs/Qf++AAEhAn/+lg1UDWP/+EIMABh7/oAAO/8CDAAII/viCAALP/mCEAAoD///t",
  "3d3t7//t7oLdA97///aFABED/7K6MAAAswBv/4BDAATqMAWFAAIE/5CCAAsQf/8gOFn/wAAe/4CJAAIB31CCAAKv//uRAAMH//4QjQACB//7gwAIv/8wAAAB",
  "7/9AiAAA34z/APiHAAMB3//+g/8D7///74L/AOKFAAUF/0CP74CCAAKf//6D/wPv//4QgwAHHv+gAB7/wXiCiAiM//yIiIv///iEAAoD///LzMy9//y8u4LM",
  "BMvP//+AhAAQCv+RIAAAAeUAb/+Ab1AAX/iGAAIK/3CDAAqP/87qKv+gAB7/gIoAB1/2AAAG///ikQADB//+EI0AAgf/+4MACL//QAAAAe//UIgADt//cjMz",
  "Mr/vgjMzJP//tYcADwHv/hERv/4hFf74ERn/+jGFAAUL+AB/74CCAAKf74GDEQMU//4QgwATHv+gAB7/wJ3N3dzf//7N3Ny7u7qEAAoD//4QAAAK/4AAM4MA",
  "Az//9iCDAAMRX/9gggALBvUAb/+AHfYACP/ChAASEU//QAAAJXrv//kgC/+AAB7/gIoABwn/cABO//9AkQADB//+EI0AAgf//IMACL//QAAAAe//QIgAAt//",
  "UIIACK//UAAAAe//IIcADgHv/hAAv/4QBP/3AAn+94YABU+wAH/vgIIAAp/vcIMAAwP//hCDAAYe/6AAHv/AgwACDv/yigALA//+EAAAT/oAAD6kggACP//g",
  "gwAEAc7//0CCAAwc9QBv/4AJ/1AB3/wQggAGAc7//yA4rYP/CEAADf9gAB7/gIoABgHP+hLf//aSAAMH//4QjQACB//7gwACv/8gggAC7/9AiAAO3/9gEAAQ",
  "r/9gEAAC7/8ghwAOAe/+EAC//hAF//cBCf74hgAFzRAAf++AggACn+9wgwADBP/+EIMABh7/oAAe/8CDAAI//7CKABED//4QAAHPsQAABv+iAAA//+KEAAMU",
  "3/8wggAMn/QAb/9wBf/hAF//sIMABBXf/hA/gv8K7/8gAB7/QAAe/4CLAAUu/8z//3CSAAMH//4QjQACB//9g4gI3/+oiIiJ//9AiAAC3/9QggACn/9QggAC",
  "7/8ghwAOAe/+EAC//hAF//cACf73hQAGB+MAAH/vgIIAAp/vcIMAAwT//hCDAAYe/6AAHv/AgwACf//DigAHA//+EAAI/BCCAAaf/TAAP//hhQASX/9AAAAI",
  "//IAb/9wAv/3AAz/9oQAEW/+IAn//7WP/yAAP/4QAB7/gIsABAPf///nkwADB//+EI0ADwf//9zd3c3//+zd3c3//0CIAALf/7iCiAjf/7iIiIn//yCHAA4B",
  "7/4QAL/+EAX/9wAJ/veFAAYcMAAAf++AggACn+9wgwADBP/+EIMABh7/oAAO/8CDAATP/q/YMIgAEQP//hABf8IBEiNFn//RAD//4YUAEj//cAADv//AAG//",
  "cADf/AAF//yEABE//0AC/6QAf/8gAG/6AAAe/4CMAANv///BkwADB//+EI0AAgf//IMAAr//MIIAAu//QIgAAt//7ILMCP//7MzMzf//IIcADgHv/hAAv/4Q",
  "Bf/3AAn+94UAABGCAAJ/74CCAAKf73CDAAME//4QgwAGHv/ERF7/wIIABgT/+gb/+0CHABED//4QB//c3e7//93/+AA//+GFABMe/7AAPv//UABv/3AAv/0Q",
  "Ae/+EIMAER7/kACYAAB//yAAj/YAAB7/gIsABQXv///+g5IAAwf//hCNAAIH//uDAAi//zAAAAHv/0CIAALf/2CCAAiv/2AAAAHv/yCHAA4B7/4QAL/+EAX/",
  "9wAJ/veJAAJ/74CCAAKf73CDAAME//4QgwAGHv/+7u//wIIABwz/4gBe//owhgAFA//+EALvgv8I/IQD//wAP//hhQATHv/yAI//+gAAb/9wAK/9AACv/hCD",
  "AAIe/9CDAAp//yAAv+EAAB7/gIsAAo///oL/AaUQkAADB//+EI0AAgf/+4MACL//QAAAAe//QIgAAt//YIIACK//YAAAAu//IIcADgHv/hAAv/4QBf/3AAn+",
  "94kAAn/vgIIAA5/vgBCCAAME//4QgwAGHv+xES7/wIIAB3//YAAE7//mhgARA//+EACv//2WIAAAz/0QP//hhQASHv/2ACvtcAAAb/9wAK/4AACP+4QAAh7/",
  "84MACn//IALvkAAAHv+AigAEPP/+cX+C/wHZUY8AAwf//hCEAAAVhwACB//7gwAIv/9AAAAB7/9AiAAC3/9gggAIr/9gAAAC7/8ghwAQAe/+EAC//hAF//cA",
  "Cf73ACCHAAJ/74CCAAKf73CDAAMC//4QgwALHv+gAB7/0AAABP/4ggADTv//gIUABwP//hAAT7cwgwAFj/gAP//hhQAFLv/4AAARggAJX/9wACmBAAAokoQA",
  "Ai7/9YMACn//IAX/MAAAHv+AiQAGGO//owADv4L/Av63QY0AAwj//hCEAAGPoYYAAgf/+4MACL//MAAAAe//QIgAAt//UIIACK//YAAAAe//IIcAEAHv/hAA",
  "v/4QBf/3AQn++AHahwACf++AggACn//Ig4gDiv/+EIMACx7/oAAf/WAAAE7/gIIAAwT///iFAAUD//4QAASFAAUEQAAv/+GFAAI///mCAAVZh2Wv/3CLAAI/",
  "//aDAAR//yAK+YIAAh7/gIgAAwbf/7SCAAEF34P/A/7JdiCKAAMH//4QgwADBf/9MIUAAgf//IMRCL//QREREu//QIgAAt//YYIRCK//YREREu//IIgAEO/+",
  "EAC//hAE//cACf74CP+QhgACf++AggACn//sg8wDzv/+EIMACh7/sAAFMAAABe/mhAADX///QIQAAwP//hCHAAVXZUR//+GFAAJP//mCAAElnoL/AGCLAAJP",
  "//aDAAR//yAu4oIAAh7/gIcAAxbP/qSEAAEWz4T/BPtAAAABhyIDGP/+MoIiBCFO///2hQACB///g+4B//+D7gL//0CIAALf//6K/wAghAAAAYIREO/+IRG/",
  "/iEV//gRGf73P//5hgACf++AggACn+9wgwADA//+EIMAAh/+UIMAAwGf+zCEAAMI//+whAADA//+EIcAATevgv8A0IUAAm//+IMABAHP//8wiwACb//1gwAE",
  "f/4wj1CCAAIe/4CGAAM47/tyhgABBa+C/wH+QIIAAAWI7gH//4Tug/8AMIQAAgf//YNEATMzg0QC7/9AiAAC3/+Vh1UDVv//IIQAAQXukv8AYIUAAn/vgIIA",
  "Ap/vgIMAAwP//hCDAAEGUYQAAl38UIYAAr//4YQAAwP//hCIAAQD3///oIUAAj//84QAAl//+owAAk//0YMAA4//IfiDAAIe/4CEAAQDfP+3MIgABAJ8///1",
  "hACSMwAyhQACB//7iQAC7/9AiAAC3/9QhwADAf//IIQAAAGCVRFURFVVVERVVURFVVVERVRERBCFAAKP/4CCAAKf/2CDAAIE//2KAAJc+1CHAAIu//GEAAMD",
  "//4QiQADb//9IIUAAgjsQIQAAi78cIwAAgjrMIMAA37XB6CDAAIe6jCDAAMEvKhBjAACN67AngACB+yTiAACAd2liQACzsgQhwACAu2UoQACftowggABnsaE",
  "AAID7IKJAAIayDCIAAIG74CEAAIC7ZOKAAI+2nGHAAAQhQABAyCOAAAQhAACEgABhAABARCEAAEBII8AAQEgnwAAEIoAABGKAAARigAAEKIAAAGEAAABhgAA",
  "EIoAAAOLAAAShgAAEIsAAAH/AP8A/wD/AP8A/wD/AP8A/wDUAAEDEYQAARMR/wDmAAMu7sxQggADP+3LMIwAA2yphxCCAAMbuohAjAADBIZUMIIAAodUMZEA",
  "AlhkMo8AAQEwqwABAWKUAAE4MIoAAFOJAAAhhAABCGKEAAICdBCVAAAyjAADL//3EIIAAj//9o0AAn//6IMAAx//+zCMAAkI//+gAAAB///lkQACr//ojwAC",
  "CPkQiQAAII0AAQEQhgABKBCGAAMF/rcwkgACHPxxiQABv5OIAAGOlIMAAgb/tIMAAwf/2WKIAAFLUYgAAgPtQIsAAi7/4IMAAj//4I0AAn/vcIMABh7/4QAA",
  "B0CJAAIH/vmCAAcB7/8wAABKEI0AAp/vgI8AAj7/1ogAAgLqEIwAAgbYIIQAAgHPwoYAAwj//6CKAAECtIUAAwHP/mCDAAFkEIIAAZ/1iAACC/+igwACf/+A",
  "ggADDP//tIgAAU/9iIgCjf/3iwACLv/hgwAGP//hAAAJsYkAAn/vcIMABh7/4gAAT/aJAAIH/veCAAcB7/4QAAHfw40AAp//cI8AA8///5CHAAIM/8KKAAUm",
  "AAb/+4mDmQOM//5QhQARDP/zAAVwABZmZmd3d2Zmff5ghQANLv/6EAAAAf/ZYgAAf2CIAAMC7/5QggACDP/3ggACT//1iQAAX4z/AMGKAAIu/+GDAAc//+EA",
  "AF/8IIgAAn/vcIMABw7/4QAC3/+AgwAAAYMRAhf++IIRCBLv/iERGv/+QIUAAQEQhAACn/9wggABBCCJAAUI///DIAOGVQOv//5AiQAEz3AG//2EuwO9///B",
  "hQAHP/+wEU74AB+I/wD5hQANBf//oAAABP//+hAAXyCJAAJv//SCAAgF//4QAACv/lCJAAJ//+GHEQMd//xxigACHv/hgwAHP//gAALf79OCAAEBvIPMAu//",
  "7IPMB9///c3O///6gwABX++C/wrv///v///v///+/oL/APOFAAIE6mKDAAKv/4CCAAFf5YkABl///CAACf6E/wTu/u7vsIIAAQSHg4gFi//3Bv/3hAACCP75",
  "hgAAj4T/DIAFZmZt//tmZo//2BCFAAyf//UAAAf//1AAAD9wiQACC//8gwAJz/8gAALv0wAFgIcAAl//4YcAAg3/9YUAAQXcg8wC3//9g8wE3//9zM6C/wAw",
  "ggAAeIOIAr//yIOIB5//+YiIeId1gwAAFYNVA0n/+kWCVQfv/mVVVFVVQYUAAgT//oPdAv//7YLdAv//gYcAAwLv/6GCAIkRgwAABYf/AnX/+IQAAgj+94UA",
  "BwHf/aqq///2ggAHDf/1AAA//5CGAAcd//oAAAr//YIAAR/AiQADBP//MIIACo/8AAAI+xAALvoQhgACT//hhwACDf/1hQAAAoSIAp//+YOICK//+YiIeHd3",
  "IIcAAm/vcIMAAg7/4I0AAgb+94MAAu//EIoAAgT//oPMAu//3ILMAv//94cAAhz/+JIAACODMwU8//12//eEAAII/viFAAcF/+IABP/6EYIABy//4QAAX/+Q",
  "hgAHBv77AAAN//iCAAEM84oAAs//MYIRCjqkERE+oRESv//ChgACT//hhwACDf/1iwACDv/ggwACL//gjAAKEH/vgEuVEAAe/+KKAAUGQAAI//aCAAcB/+oQ",
  "AAAbUIYAAgT//IMAAq//cIIAAr//YYcAAq/+UJcADQz/9Qb/9wAFl2VACP73hQAGC/9wAAr/oIMAB2//kAAAb/+AhgAHAd/1AAA///OCAAEJ+YoAC2/7Cv7/",
  "/u7u/+7/7oP/APuGAAJP/+GHAAId//WLAAIu/+GDAAI//+GNAAl//4AK/9UAH//higAFCqAABIcwgwAGVSAAAAGv5IYAAgT//IMAAp//cIIAAr//MIYABAn/",
  "sgBBlgANHv/zBv/3AQj//mAI/veFAAZP+xAAL/oQgwAHr/8wAAB//3CHAAYWQAAAf/+wggACBv4giQALA1ECVERUr/9USv/2g0QAQoYAAk//4IcAAg3/9YsA",
  "Ai7/4YMAAj//4Y0AC27JIALv/0AaqEAAJIgABAz93d3MhN0AzILdA97//jCFAAIE//yDAAKf/3CCAAK//0CGAAWP5wAC7VCQAAABgwANP//hBv/3AQf+9QAI",
  "/veFAAy/0QAAj4ADxQAAAe/5ggACn/9QhgABGSCCAAK//1CCAAID/5CJAABxhAAFf/4AB//hiwACT//lh1UCXv/1iwACLv/hgwACP//xjQAAEYIAAr/vkIMA",
  "Ab9ghwABb/yIzAa7zMy9///zhQACBP/8gwACn/+AggACv/9AhQAHCPowAAn/+0CJAAAghAABC4CCAA1f/8AG//cBCP/0AAj+94QADQT/2HZn7WZ9/4AAB//R",
  "ggACz/8whQAHAb/UAAAC7/yEAAHf84gAAhn9MIIACRCP/hEI//IBAiCIAABPi/8A9YsAAi//4YMAAj//wJEAAn/vUIIAAgj/+YYAAgX/4IgABiMAAAj//HOF",
  "AAIE//yDAAKf/3CCAAK//0CFAAecQAAAP///5ogAAQfmhAABA/mCAA2P75AG//cBCP/0AAj+94QAAAyH/wr9MB3/QBmXaf/+EIIACgTd3d7//2AABv/2hAAB",
  "j/yFAAUH3d3v/+aDAAh//gAH/+EALdSIAAJP/+KHEQId//WLAAIsyUCDAAQqlhAAcocAACiGiAGv/oOIA5///7GEAAMBr//AhwAGAd9gAAz/oYYAAgT//YNV",
  "As//pIJVAt//QIUAAECCAAO///kQiAACT/+QhAARb7EAAK//YAb/9wEI//QACP73hAASj6//dF7+VF7/6kCf9gAGr///+4MACgF3d3v//7EAC//RhAACT/+A",
  "hAATA3d3v//7EEiIiM//iIz/+Yjf/3CHAAJP/+GHAAIN//WVAAIJ/TCGAAAdgu4A3oLuCe3d7u7e7u3d3dSEAAQL//+QAYYRBRv/+RAv5ocAAwT///6E/wD+",
  "hP8AQIgABAX//7AUhUQGRVVF7//7IIMAEQv8IADP/zAG//cBCP/0AAj+94MAEwPkT/8wDv4QDf+gBv5QAAAE7//0hgAHB/74AAAu/1CEAAIM//aHABB/74AA",
  "Td3d7//d3v/+3e//9ocAAk//4YcAAg3/9YcAADiMdwKv/+SJAAECg4UAAQSCiQAFDv/+IAz+iP8CkGsghwACBP/9gxEIr/+BERAAz/0giAAFHf/9EC7+g/8A",
  "/oL/A/7u73CDABEC79IC//0QBv/3AQj/8wAI/veDAAwDMF//MB7+IB3/kH/DgwACz/5whQAHAQj+9wAAf/uFAAMG//9QhQADEI/vcIMACY/+EAj/8gB//1GH",
  "AAJP/+GHAAIN//WHAABehO4C7///hO6C/wBgiAADBv6lEIMAAwj+tiCHAAQH/9QAA4ZVBVRVVTAQEIcAAgX/54MAB5//cAA6dIhBiQAEr//BAAGFEQKP/7GC",
  "EYUAEH/9FP/6AAb/9wEI//MACP73hQAJX/8wHv4QHf+o5oIAAxEAaXKHAAkH/vgAAM/zAAAlggADAd//9oYAAn//gIMACY/+EAj/8gB//hCHAAJP/+GHAAId",
  "//WNAAIK/vyEAANP//gwiAADC///gIMAAwz//oCIAAE0EIwAAgPpEIYAAgJ2IIMAB5//gAAY/+piiAADBf//oocAAn/voIgAEAz/uf/2AAb/9wAJ//IACP73",
  "hQAPX/8wHv4QDf/HEHUAAe7LoogAEQf+9wAE/4AAAG/GEAAAb///gIUAAm//cIIACxCP/hAI//IAj/8XgIYAAk//4IcAAg3/9Y0AAgr//IQAAk//4IkAAj//",
  "44QAAj//4pgAAh3/w40ACJ//cAAAGv/+kocAAy7//+WHAAKP/6CIAAADgv8M8gAG//cACf/iAAj+94UAD1//QS7+IR3/kAL/2EHv/2GIABIH/vcACfwQAACv",
  "/9gwAAz///wwhAACb/9wgwAKf/4AB//hAH/+XviGAAJP/+WHVQJe//WNAAIK//yEAAJf/+GJAAKv/2CEAAKP/4CIAAEBmoSqg5kAqYKqBKnf//9QjAAJr/+B",
  "EiMzv//9QIYAA7///3CHAAJ//6CJAA+f///AAAb/9wAK/+EACP73hQAOX//+///+//+QBP//ke/9iQASB/73AC7jAAAB7//+YAAD7//qMIQAA2//gEiCiAvP",
  "/5iM//mIz/7v/5CFAANP///vhf8D/v//9Y0AAgr//IQAAl//4YgAAwP//2KDAAQB7//qcocAAQGrg7sEus////yEu4KqAGCDAAkEmJmZmqqru8zvhP8D7f//",
  "9IUAAAiC/wBwhwACf/+giQAPHv//cAAG//cAC//RAAj+94UAEV//hF7/ZV7/kAf/9AHv/hAAMIYACwf++ACPUAAABv//wYIAAl/8MIUAA2//gFyCzAvv/9zO",
  "//3M7//Lu5CFAAJP/+KCEQCIgxECHf/1jQACCv/8hAACb//hiAAEC//c/qOCAAUI/9TP/oGMAAQDv//7MIMAAQJQhgAABIn/CP7Kh1MQTv/9EIQABF/6v/9w",
  "hwACf/+giQAPBv//QAAG//cADP/AAAj+94UAEV//IA7+EA3/kAv/sAHv/hAE+IYABAf++AL3ggADC///UIIAAQfihgACb/9wgwAJj/4ACP/yAH/+IIcAAk//",
  "4YIAAEyDAAMM6myRjAACCv/8hAACb//QiAAOb/4h3/5QAAAu/jAb//wgigAEA6///3CEAAJe+hCFAAEB34T/BO3Kh1MhgwADBP//QIMABQPvgK//cIcAAn//",
  "oIkADwHv/7AABv/3AA3/oAAI/veFABJf/zAe/iAd/5Ae/0AA7/4ALf+hhQAEB/74CICCAAI///uEAAAghgACb/9wgwAJj/4QCP/yAH/+IIcAAk//4YIAAQ5Q",
  "ggAEAhK//CCLAAIK//yEAAJ//8CHAA8C7+MAT//yAAC/0wAB3/+wiQAFAo7//FyygwADCP//w4YABq/+7bmGUyGIAAJv/zCDAAUu5QCv/3CHAAJ//6CJAA8F",
  "///1AAb/9wAv/4AACP73hQATX/8wHv4QHf+QX//Mzf//3O///BCEAAMH/vcBgwACj//zjAACb/9wgwAJj/4QCP/yAI/+IIcAAk//4YIAAQrAgwADPf//5YsA",
  "Agr//IQAAo//wIcADwv9MAAJ/vcACfogAABP//OIAA8Dn//pQE39IAAAA8////5AhQACfEQgigADBSAItoMABgLbIACv/3CHAAJ//6CJAA8K///9EAb/9wBP",
  "/6VDGP74hQASb/8gHv4gHf+Qr+iIif/+iIeHd4UAAgf+94MAAwHv/4CMAAJv/3CDAAl//gAH//EAf/4ghwACT//hggABBPaCAAUF7///3TCKAAIK//yEAAKf",
  "/7CHAAmfoQAAA//2U45QggACCf/zhwAQFs/9lRAI///BAAB+///YMhCFAA8RB9cxAAAREQAAEREAAG/UhQAGCXAAAK//cIcAAn//oIkAAC6C/wVgBv/4AH+C",
  "/wK6//aFAA5v/gAO/hAN/5HvcAAA7/6JAAIH/veDAAIH//yNABBv/3AASZmYz/+ZjP/5mc/+IIcAAk//4YMACN4QAAB////GEIsAAgr//IQAAq//oIYAARrm",
  "gwAEe2P//sOCAAID76CFABABat63MQAEz///+QBM//2VEIgADwf//t3d7u7d3e7u3d7//3GIAAKv/3CHAAJ//6CJAA9//d//wAb+wwCv/c/+FahAhQAPf/5V",
  "Xv9lXv+F+gAAAe/+EIgAAgf+94MABR3/8wAAWIoAEG//cABLzM///8y9///L7/8ghwACT//hgwAGb7AAGf//tY0AAgr//IQAAs//gIYAAUkghAADA///QIMA",
  "AiMKoYQADgOWMAAAA6///Vn/av/IQYoADwf+/bzM//68zO//zMz///WIAAKv/3CHAAJ//6CIAA0B3/Vv//MCQgAB7/m//YgAD3///v///v//rbAAAAHv/hCI",
  "AA0H/vcAACYAb/9wAAAuw4kAD2//cAATAC7//gAH//4gbZSIAAJP/+GDAAUd+QPP/pOOAAIK//yDAAMB7/9gjQACA//+hQACb/wghwAJAo7//GAs//lawIsA",
  "Dwf+9wAB7/gAAJ/8AADf/1CIAAKv/3CHAAJ//6CIAAUG/8Au//eCAAUF//S//RCHABKf+xEu/iEd/8kQAAAB7/4QACxQhQAIB/73AATmAM/7ggACBv5QiAAO",
  "b/+ABOUAn//+EAj/7rABiQACT//hgwAEBv+++2GPAAoK//wABEIRF///QIQAAAGHEQMU//4hgxEDFO//1IYACgKO/+lABO//8gL6iwAPB/73AAHv+AAAn/wA",
  "Ad//IIgAAq//cIcAAn//oIgABQ3/MAr/+oIABQv/wM/9EIcACK/4AB7+EA3/kIMABe/+AADP9oUACAf++AB/kAb/4oMAAc/3iAANb/9wj5AC7//+EAj/6PiK",
  "AAJP/+GEAALP/jCQAAoK//wABZ3+7//+EIQAAQb+hv8D7////of/ADCEAAwEr/6mIACP///4AJ+higAPB/73AAHv+AAAn/wAAd//IIgAAq//cIcAAn//oIgA",
  "BW/4AAX/+4IACE//UM/9EAAAE4QACL/2AB7+EB3/pINVBu/+VVr//4CEAAgH/vcr+wAd/1CDAAJf/3CHAA5//5r8AAr///4QCP/j32CJAAJP/+GEAAI+/8OQ",
  "AAkK//wAAAF////6hQAAAYdVAkj//oVVgkQAEIMABjjP6VEAAEyC/wT8AC79QIkADwf+9wAB7/gAAJ/8AAHf/yCIAAKv/3CHAAJ//6CHAAYB38AAAe/7ggAI",
  "z/sAz/0QAAA5hAAJ3/MAHv4QHf+r/ob/Au7u4oQABwj//N/SAH/4hAACDP/1hwAOb///4wBP/+/+EAj/8Y/2iQACT//hgwAEAxb//4GPAAIK//yCAAMJ///z",
  "jgACAv/+jAACCMpzggAKKf//56/+EAX/+jCIAA8H/vcAAe/4AACf/AAB3/8giAACr/9whwACf/+ghwASCP4gAADP+AAAB//iAM/9EAAAaoMACQHv0QAe/hAd",
  "/5CCEQIS7/6DEYUABwf///5AAu+ghAADBf/+IIYAD3///2AB3/qP/hAI//Iu/3CIAAxP/+EAAAJq2iCP//1hjgACCv/8ggADBf/9QI4AAwP//hCLAAABgwAM",
  "GO//2CCf/yAAj//7UYcADwf+9wAB7/gAAJ/8AAHf/yCIAAKv/3CHAAKP/6CHAAE+9IIADTuhAABP/1AAz/0QAACbgwAJA/+QAB7+EB3/kIIAAgHv/okABwr/",
  "//YACvwQhQACv/+ghQARA9//+QAI/9F//hAI//II//oQhwANT//gE2nf/EAACP///YONAAIK//yCAAIDqWGPAAMD//4QjwAPKO//thAAr/8wAAn///6mIYUA",
  "EAf+9wAB7/gAAJ/8AAHf/yAghwACr/9whwACf/+ghwABz2CFAAoE7/UAAM/9EAAA24MACQb/QAAf/xAd/5CCAAMB7/4QhwARAp///4AAf8EAAAESNFaJ3//0",
  "hQARL///wQBP/SCP/hAI//IB3//VhwAGn//73//7QIIAAH+C/wHIMIsAAgr//JUAAwP//hCOAAM5//2DggAF3/8gAACPgv8B+xCEABAH/vgAAe/4AACf/AAB",
  "3/8V1IcAAq//cIIABwJmVDIRr/+ghgABCfaGAApe/kAAAM/9AAAC+4MACQn8AAAagwAN/5CCAAMB7/4QhwARA///+gAa/7iqvM3u///9nv/5hQATCv/+IALv",
  "wgCP/hAI//IAT///tRCEAAArg/8B+kCDAAEE34L/Av2nQIkAAgr//JUAAwP//hCMABICff/YQAIhAQb//RAAAAXf//+ihQARB/73AADv+AAAn/wAAN/+Tf5Q",
  "hgACr/9wggAHAmi+/+7//5CGAAFvUIUAAgf/soIABs//h4iM/lCCAAEN9YIABDIRLv+QggADAe/+EIgABH//wQAMhf8F/ZYgCf/9hQATAu/1ABz7EACP/hAI",
  "//IAB////TCEAAAegv8B+kCFAAApg/8B/WCJAAIK//yVAAMD//4QiwALSL7qYgAAGM7t3//6gwACKf/8hAATEiIY//gSIu/5EiKv/SIi7/7f//aGAAKv/3CE",
  "AAECn4L/AGCFAAEF5IUAAgO/5oMAAL+E/wDQggABP7CCAAR77u//gIIAAwHv/hCIAAQc/yAABIP/CP2nMAAABf//IIUAEW+wAc+AAACP/hAI//IAAI//kYUA",
  "BAf//+kwhwAAS4L/AICKAAIK//yVAAMD//4QigACAZhihAAEFM////SEAAE69YQADo/v7///7+///+/+///+74T/ADCFAAKv74CFAAQI///9EIUAAQMghAAD",
  "Ap/4IIMAAJ+E/wCQggABnyCDAANN//9gggADAe/+EIgAAQT3ggAEz//sljGDAAMB7/8ghQADCSAc5YIACY/+EAj/4gAACPyGAAMB7+ggiQACSv/7iwACCv/8",
  "lQADA///EJMAAy7//4CFAAAxhAAAFI9EAjREQ4YAAq//cIUAAwL//7KMAAMDntcQhAAAKoLuBu23EAAAAvaEAAMG//sQggADAe/+EIkAAFGCAAJvhCCGAAHP",
  "/YcAAgLKIIIABY//EAj/8oIAAHaHAAGbEIsAASfFiwACCu2jlQACA+2llAACC+ylpwACnscQhgABmWONAAFtpIcAghEAEIMAAQVwhAACA9thgwACAd2kjgAA",
  "FogAAUzUhwABAUCDAAV+xgAH7GCLAAAQmgABARCXAAARlQABARCoAAARmAAAEZ8AABGpAAABggAAEP8A/wD/AP8A/wD/AP8A/wD/AP8AiQAAEP8ApAABVSCZ",
  "AAEEYZMAAwGph2STAAJeuVCaAAI1MhCWAAEWYMIAAEKZAAByiwAEAv/sqCCXAAMN/rhAkQADAf//5pMAAwn/+yCLAAIBphCKAAOP/usQhQABBoGLAAMBSd/3",
  "hQABBECCAAECxokAAQZghAABAyCDAARpAAABEIUAAQgghAAAFIMAAFGFAAMB78lzlgACBv5QigAHC///uCAAAAGQAAmMEAAAT//7YAAgjwADAe//MIMAAEaI",
  "AAAghAADAc//kIwAAm/XEIkAAn//s4YAAgL+cYkAARWdgv8AcIQACQj7YQAALf9wCKSGAAFP+IQACwf6UAAABv+QAAfXMYQAAZ/VhAAHL8YQAAj6ETCDAAMD",
  "///VkAABERGDAAJO7/eKAAJ///iDAAEcoIkAAEaDZgpp/8EAAL//kAAE5o8AAwHv/yCCAAIB34CHAACzhQACX/+whAABCKCFAAIJ/8OJAAJ/74CHAAJf/DCG",
  "AAIDeu+D/wD4hAAKB//+3d3v//gI/8eFVQLv/6GDAAsH//2qqr//+gAH//6D3QPe//+BgwAILv/u3e//stkQggAGBf/+EAAAk4YAAZ3Ng90Gze7u3N3d3IL/",
  "AKCIAAoE///nd3Znd8/7EIgAAJ+F/wn8IAT//5iIjv9wjwAC7/8gggADCv76EIYAAOeFEQIc/lGEEQFf+oUAAwHf/lCIAAJ/75CHAAoL/+QAAATIMRNq34L/",
  "BO25dGgQgwALB/78iZjP//+Y///vg/8D7///+oMADAf+/JmZr///sgf+/byDzAL///iDAAgu//zL3//9v8KCAAcI//oAAAj+QIUAAFiEiAOJ//+YgogDh4h3",
  "YIgAAC6I/wDTiAAAJINEBI///nAMhf8A+YcAAQbchN0Kzf//3N3d3N///9GFAAAEkP8AkIUAAm//9IgAAn/vkIcABQP//iAABYP/BO27uGQhhwAKB/73AACv",
  "//l5//iEEQMS7/9ygwALB/73AAAv//20B/73gwADAe//YYMAEy7/4QB//9l+/SAAAAz/9AAAT+/liwACAf/+jwADAc//pINEA17//aWNAAy//4AAf/9yIiLf",
  "/6cQhgAAA4WIA4n//5iEiAF3cYUAARz+g6oMmYmqmqqpmJqqqv//+IUAAwz//RCHAAR/75AAQoYADZ//sAAF//1UIRAE7dzChwAKB/74AQHv/5AI/veEAAMB",
  "7/8ggwALB/74AQB///MAB/73gwACAe/+hAAQLv/hAJ//QAv/s9zMz//9zdyC/wBggwABCFCEAAMD//4QhQAAmIcAAhv/94QAAp//kooADlUgAAb/9gAD7/cA",
  "AAX/95AAAu//EIsAAgK/+4IADXuYggAAA6mHUAAB7/1ShQADBP//YIcABX/vkAHsEIUABi//9AAF//mCAAME//5QhwAKB/73AAT//hAI/veEAAMC7/8wgwAL",
  "B/73AAC//4AAB/73gwADAe/+EIMAFC7/4QDP+wAG//eIiM//qIiIh4h3QIMAAgqgEIIABAED//4QgwADARf/cIYAAq/9UIMAAgj/s4IAAIOHABFe/HEe/UAA",
  "HP5wAAAN/UAABRCIAAwKyplAAe//MAAcypgghgACLf/4ggAMn/+yAAAF//5QAIv/oYcAAs//oIcABX/vkAn/sYUABgr/9wAF//qCAAYE//oAAAOAhAAKB/73",
  "AQj/9gAI/veEAAMC7/8wgwALB/73AAHv/RAAB/73gwADAe/+EIMADi7/4QLv9AAC//sAAK/+EIkAAQz+hO4C7///he4C///3hQACGv/jhAABf7SCAAIK/mCG",
  "AAgC3/2/oQAAn/mCAAVvkQAAf8OIAAwM//ogAe//MAAf//gQhgACf+/zggALn+9AAAAE//oAB//liAACb++QhxEGj++RT//6EIQABgX/9wAF//qCAAcE//gA",
  "AB37IIMACgf+9wAL/7AACP73hAADAu//MIMACwf+9wAE//UAAAf+94MAAwHv/hCDAA0u/+EF/7AAAM/+EAL/94oAAk/7q4O7Aqz//4W7A7///2CDABEBv//9",
  "y7u7vLz+qsy7y9//+iCGABEt//wAAAf//tu7u/6qu7z//mCHAA4L//IAAf/7EAAe/9AAAJSEABJO/3fczMzv/+zMzM7//9zf//wQhwADHf5APoX/AP6F/wBw",
  "hAAGAd/SAAX/+oIRBxT/9xERv//TgwAKB/73AB7+IAAI/veEAAMC7/8wgwALB/73AQj/oAAAB/73gwADAe/+EIMADS7/4Qf/QAAAr/4QB//AggAAFYYAAc/h",
  "hAACAv/+hQADL//nMIMAAz3+//yCmQOY3//8gpkDn///cIYAEQT//2AAj9//27u8///bu///44cADwv/8wAAVCAAAB7/0QAG/lCDAAIDYwSCiAzP/7iIiIr/",
  "/YiHd4cQhwADAVMABYZVBq//tVVVVCCFAAMUIAAFhP8D7///74L/Af4gggAKB/73AF/3AAAI/veEAAMC7/8wgwAMB/73AAz+IAAAB/74AYIAAwHv/hCDAAQu",
  "/+EK+4IABY/5AB3/YYIAAZ+hhAACK//hhAADA//+EIQAAl//UIMABAbtSP73gwACz//RggACDv/ziAAQf//ACMOP/1AABP/9AADf/iCHAAIL//OFAAYO/9AA",
  "Lv/1iQAKj/9AAAAD//oABKGJAAABiQACf++AjAACBf/8glUCWP/4g1UBVBCCAAoH/vgAn8AAAAj+94QAAwLv/zCDAAUH/vcALvaCAAIH/veEAALv/hCDAAQu",
  "/+EN84IACxdxAG//7t3d3v/8QIIABALf/8ADglUEUgP//hKCVQNTAI/2gwAFAqxgCP74ggADCf//UIIAAh7/8ogADwz/4QIAj/9QAAr/+AAA3/2DAAACg8wF",
  "3//9zMzdgswD3//9zIL/AFCFAIIRC5//YRERFf/7EU7+UIgAAT6AiAACj++QiQAFMQAABf/6ggACA//hiAAKB/74Ad8wAAAI/veEAAMC7/8wgwAFB/74AG+g",
  "ggACB//8g4gDif/+EIMABC7/4D+ghQAIz//9vMzM///iggATCP7/cAr+//72A//+Bf7//vkAv2CDAAUDUAAI/viCAAJP//mDAAIe//KIABAG/4ADII//UAAu",
  "//IAAN/9EIIAAAGDiAKN//qFiAef/+iIh4d3MIQADwLv7/7///7//+////7///SIAAXP+hAAAkCEAAJ/75CIAA8D6xAABf/6ARABBf/RAQBRhQAEB/74BPaC",
  "AAII/veEAAMC7/8wgwAFB/74AK4QggADB//+zYLdA83//hCDAAQu/+B/IIQACQf97/cAAAHv+iCCAAQH//wQAYMRAwP//hCDEQEB1YcACAj++AAAAt//wIMA",
  "Ah7/8ocAEQERVQBP0X//UACP/5AAAN/9EIcAAgv/8oUAAg7/0IoAD0VVVb//lVVVWP/9VVRVQyCDAAoEiIiM///DAALbQIMAAn/vkIgAEBz/wwAF//oFxyAE",
  "/7AAB/wghAAEB/74CrCCAAII/veEAAMC7/8wgwAEB/74AvSDAAIH/veEAALv/hCDAAMu/+C4gwAKFgAvw+/3AAAB7/eEAAGLgoUAAwP//hCEAAAQhwAICP74",
  "EREr//0hgxECLv/yhAABCO2C7g/d7v/8r/9RE+/+IRER3/0QhwACG//zhQACHv/QjQAHj/9QAAAD//qCAAEM1IMAAAWCzAf///oAAE/5EIIAAn/vkIUAEwbL",
  "y9///lAF//oF/+qL/9iYr//lhAAEB/74BeeCAAII/veEAAMC7/8wgwAFB/74AcogggACB/73gwADAe/+EIMABC7/4I0gggAKr6PLEf/3AAAB7/iHAABIgogE",
  "hAP//gODiABAiAAICP//7+7v///vhf8A8oQABgXLu8///LyD/wn+7///7//v//4QhgADIArsgYUAAh3pY4cAhREHn/9hEREV//uCEQKv/3CFAAgB7/5AAAAK",
  "/8KCAAJ/75CFABQEmZmN//6QBf/5Bf/+zLu8zM///0CDAAsH/vcAf5AAAAj++AGDAAMC7/8wgwAFB/73AB7TggACB/73gwADAe/+EIMAEi7/4Q7SATMo//+g",
  "Au/3ERES7/iHAABdgswJ1gP//gTczMzNYIgABwj/+1Vd//5lhFUCXv/ihwALDv/hAe/3j/+Er/+lglUB//uHAAKsYxCIAAG+QIYAAG6E7gf///7u7u///4Lu",
  "Av//+IUAAgHv/YIACAP//BAAAH/vkIgACQz/4gAG//gF//eDAAIO/+OEAAoH/vcAC/oAAAj+94UAAu//MIMACwf+9wAE/kAAAAf+94MAAwHv/hCDAA4u/+EG",
  "/APv7///5ALv/++C/wD4jAADA///EIQAAQUQhgAHCP/TAK//rXCEAAJ/+SCHAAoe/+ED/+B+xwLf+4MAAX7RhwACr/6Yh4gCe//2hgAAFINEAq//+oREAY+U",
  "g0QAQoUAAwHv/RCCAAe/75AAAH/vkIgACgz/4QAG//gF//gBggACHv/ghAAKB/73AQT/gAAI//yEiAOJ//8wgwALB/73AACf4wAAB/73gwADAe/+EIMADS7/",
  "4QHvgDM1//xyAu/6glUB7/iMAAIC/+iFAAFfw4YABwNkED3/5wT4gwADK//7IIcACx7/4Qb/UBEALf++UIIAAo/7EIYAAK+M/wCAiQADA+//oIQAAgr5IIkA",
  "AgHv/YMAB1//4gAAf++QiAAJDP/hAAb/9gX/94MAAg7/4YQACgf+9wAAz/QACP/+hMwDzf//MIMACwf+9wAAP/0QAAj/94MAAwHv/hCDAA0u/+EAr+IAAv/3",
  "AALv9oIAAe/4jAACAlUghAADA+/+UIcADQbv+zAB72AAAAXv///khwARHv/hCfoAAAPf+ArzAAAI///ThgAGr/+SMzMyIoMzAyr//FCJAAM+//oQhAADGv/6",
  "QIgAAgHv/YMABx7/9gAAf++QiAAJDP/hAAf/9QX//IOIAp//4YQACgf+9wAAj/wACP73hAADAe//MIMACwf+9wAADP+AAAj/94MAAwHv/hCDABIu/+EAf/gA",
  "Av/4AALv9wAAAe/4hAAAXYbMA87d79yDzAPP///4hgAOAq/8UAAb//MAAq///qUyhwARHv/hDeEAAF78QCz9EACf//uFhgACr/9wggAAEIMAAgj/9okAAwPf",
  "//6F3QTv///8c4cAAgHv/YMABwv/9gAAf++QiAAJDP/hAAj/8wX//oPMAt//4YQACgf+9wAAX/9QCP73hAADAu//MIMACwf+9wAACP/iAAn/9YQAAu/+EIMA",
  "Ei7/4QBP/RAC//cAAu/3AAAB7/iEAAA4hogCv//5hogBh3WGAAx+/WEAA8///ABd//tyiQAQHv/gP0AAKv5xAt//kAn/+1CHAA2v/4AAAAHtl0EAAAn/94kA",
  "A07///yEzAHL34P/AtljEIQAAgHv/YMABwf/9AAAf++QiAAJDP/hAAr/0QX/94MAAg7/4YQACgf+9wAAL/+QCP73hAADAu//MIMADAf+9wAABf/3AAr/+EWD",
  "VQLv/hCDABIu/+EAL/9AAv/3AALv9xEREu/4jAACn/9wjgAFbvtQAABegv8Di//HMIoADx7/4DUAGO5xAD3///S/+kCIAA2v/3AAAAHv/+cAAAn/9ogAAAeC",
  "/wDhhQAHT//H7////UCEAAIB7/2DAAcCz5AAAH/vkIgACgz/4QAL/7AF//gBggACHv/hhAAKB/73AAAe/9EI/veEAAMC7/8wgwAMB/73AAAD//sAC///74L/",
  "A+///hCDABIu/+EAHv9wAv/3AALv/+//7//4hgAAMoIABQEB7/oBEIIAAhAZIIUADQKM2DAAABn//7f/+lqgiwAOHv/hAAXbUAAG7//f/8nQiQANr/9wAAAC",
  "7/8wAAAJ//aHAAUCv/pM/+GFAAZP/7A7///ChQACAe/9hAAAEoIAAn/vkIgACQz/4QAN/3AF//eDAAIO/+GEAAoH/vcAAB7/4gj+94QAAwLv/zCDAAsH/vcA",
  "AAP//QAM/+KDEQMS7/4QgwASLv/hAB7/gAL/9wAC7/pFVVXv+IYAAY6CggACBP+ghQABr9SFAAEJlIIACAXf/8YD//MD9osADh7/4QACIAABn//WHv8Q5YkA",
  "Da//cAAAA//+EAAACf/2hwAFf/lADP/ghQAGP/+wAFz/MIUAAgHv/YgAAn/vkIgACQz/4QAu/zAF//yDiAKf/+GEAAoH/vcAAD//8gj+94QAAwLv/zCDAAsH",
  "/vcBAAP//hAe/9CDAAMB7/4QgwANLv/hAC//kAL/9wAC7/aCAAHv+IYAEH/+qaqqnP+pqpmZmqqb//+BiAAKA6//xhA9//gAvjCKAAIe/+GDAAdM/9cQf/9g",
  "zIkAB6//cAAABP/8ggACCf/2hQATAXzXIAAM/+VVVXd3VVWP/7AAAFmGAAIB7/2IAAKP75CIAAkM/+EAT/sABf/+g8wC3//hhAAKB/74ERK//+II/veEAAMC",
  "7/8wgwALB/74AAAI//4QP/+ggwADAe/+EIMAEi7/4ABv/4AC//cAAu/3AAAB7/iGABB/77mZnP/8mZnP/9mZmv//9YcACwKf/7UABO///ABP44oAAh7/4YIA",
  "CSn/xxAI//+gj1CIAAev/3AAAAb/+oIAAgn/9oUAAQSUggAADIb/A/7//8CJAAIB7/2IAAJ/75CIAAkM/+EAf/UABf/3gwACDv/hhAAKB//5nu///9EI/veE",
  "AAMC7/8wgwALB/73OIev//wAb/9ggwADAe/+EIMAEi7/+Inv/3AC//cAAu/3AAAB7/iGABB//0AABf75AABP73AAAO/+IIYADQKf/YMAAG7///4QC/5QiQAP",
  "Hv/hAAAY/7UAAa///8Bf4ogAB6//cAAACP74ggACCf/2igALDf/RERLv/RERX/1wiQADAe/9EIMABhZlMiKv/4CIAAoM/+EAr8AABf/4AYIAAh7/4YQACgf+",
  "9wTv//+QCP73hAADAu//MIMACwf+9yjv///5AK//IIMAAwHv/hCDABIu/+bf//9AAv/3AALv9wAAAe/4hgAPf/9QAAb/+QAAX/+AEAHv/YYABgS/+lEAABiD",
  "/wQwA+/4EIgACR7/4QAY3XIAACyC/wPhHvsQhwAHr/9wAAAM//WCAAIJ//aKAAsJ2BAAAu/9EAAnUrmJAAIB7/6EAAYVjP/v//9wiAAJDP/hAe9AAAX/94MA",
  "Ag7/4YQACgf++ACP//4wCP73hAADAu//MIMACgf++AAu///zAe/7hAADAe/+EIMAEi7/4B7//AAC//cAAu/3AHy7//iGABB//1AABv/5AABf/3AAAe/9EIQA",
  "EBfNphAAAAPP//mv/1AAb//ViAAQHv/hADgwAAAF7/+6//MK/6GHAAev/3AAAD//4YIAAgn+94oABgLtl0EC7/2CAAIK/7KIAAMC7/9ghQAATIL/AFCIAAkM",
  "/+EG+QAABf/6g2YCb//hhAAKB/73AH//1QAI/veEAAMC7/8wgwAKB/73AAz//4AF//WEAAMB7/4QgwASLv/hDf/TAAL/+AAC7/cAFM//9oYAEH//UAAG//kA",
  "AF//cAAB7/0QhAABKEGCAA0Bj//7QJ//UAAJ///GEIYAAh7/4YMACgGf/9YI//MF//wghgAHr++AAACv/5CCAAIJ//aKAAYI///DAu/+gogDv//+QIcAA039",
  "OveFAAQC7//8EIgACQz/9A3AAAAF//6D7gLv/+GEAAoH/vcAXacgAAj+94QAAwLv/zCDAAoH/vcAC//GAAv/sIQAAwHv/hCDABIu/+EJtyAAAv/3AQLv9wAA",
  "Lv/yhgAQf/9QAAb/+QAAX/9wAAHv/RCJAA5c//tQAL//UAAAr///2DCFAAIe/+GDAApd/9cQCv/zAM//5oYADa//cAAF//68ynUxB9txigANHv/2AALv/9zM",
  "zMu7u2CGAAUZ//MBz7OFAAK//pGJAAN/+b6rggADBf/4AYIAAh//0YQAAgf+94QAAgj++IQAAwLv/zCDAAoH/vcABGMAAE//MIQAAwHv/hCDAAIu/+GDAAsq",
  "/d0gAv/1AAAO/VCGABB//1AABv/5AABf/3AAAe/9EIgAC0v/+1AAAe//QAAACoL/Af1QhAACHv/hggAMOv/XEAAN//IAX///kIUADHuFAABO//UEjf/+ynKL",
  "AAaf/6AAAu/9jAAHBM//cAA+/pSEAAFGMYkACjv/oBz8UAAABf/DgwACG6cghAACB/73hAACCP73hAADAe//MIMAAgf+94QAAc/3hQADAe/+EIMAAi7/4YIA",
  "Cwbv4S/mAIgwAAAFQYcAEH//UAAG//kAAF//cBAB7/0QhwAJXP/YIAAABf/+EIIABH///+YQhAAHDv/hAAAp/7WCAAdP/9AAC//2EIgACwbv/2AAAEnv//62",
  "EIgABwb//9YgAe/9iwAMAY//+wAABO//2XUyEYQAAwEREyCCAAoY//0QAc/9hSABQowAAgf+94QAAgj//ISqA6v//zCDAAIH/veDAAIH/5CCAAYBAAAB7/4Q",
  "gwAMLv/hAAADv/9ABv/GIIwAEH//UAAG//kAAF//cAAA7/0QhQAKAo7+pRBnZENN//yDAAMEz/4wgwATSqmv/+EASu2DA1MhEr//oAAB33CIAAMDr//EgwAE",
  "Ke///9eIAAhO/7Kf63f//RCKAAMI///iggAAPYL/Af7uhd0R7vxAAAAEz//0AAAa///tuXd2hGYDd3iJYIIAAgf+94QAAgj//YSqA6v//zCDAAIH/veDAAFO",
  "+oMABhm7qYr//hCDABQu/+EAAZ//+AAAj//9uYd2d3d4iUCEAA9//1AABv/5AABf/3CIaP/9hQAHJ77ZUQAASM+C/wD2hAABF/mEABICj///wAS4MAAFnf7u",
  "//9gAAA8iAAEA5//1xCEAAApgv8AsYYABAXv+AAHg/8C3MzLgrsJvMzKEAAAAt//UIIAAQGfiv8AwYIAAwX//3CCAAB+i/8B+CCCAAIH/veEAAII/veEAAMB",
  "7/8wgwACB/73ggACAu+QgwAFASbf///8hAAKLv/hAAC//7AAAAeH/wH5EIQAD3//UAAG/vkAAF//gFr///yFAAGZc4QAAAaC/wDRhQAAIoUAAwf//5CEAAgB",
  "b////RAAAAGHAAQ3z/6lEIYAA0z///iFAAcBj/tAAAA674n/ANKDAAFf+YQAAQOeif8AMIMAAY/6gwABAp6K/wCAgwACB/74hAACCP74hAADAu//MIMAAgf+",
  "+IIAAT7mhgADCv//+IQABy7/4QAAHf4gggAATIb/ANCFAA9//1AABv/3AABe6jAAf//6jQADv//9MIwAAwP//SCFAAMJ///TiAAFATat/8hRiQACj//7hQAC",
  "bfpAgwACJ63vh/8AcIMAAQrhhQADAUer3YXuAOyEAAEd4YQAAwFZve+H/wAggwACB//3hAACCP/3hAADAv/7EIMABwf/9wAABeoghgADA///sYQABi//8QAA",
  "BPWEAAFZzoT/AJCFAA9//1AAA5dAAAABEAAAL//jjQACjttxjQACAtxxhgADBu24IIgAAwvbp0GLAAIEzrOEAAJLtyCGAAEkVoZ3ACCDAAECcIgAAAGGEYQA",
  "AQSAhgACASNEhVUAVIQAAgftgoQAAgfsgoQAAgF3MIQABgfsgQAAO0CHAAIBzJWFAAIu61CCAABhhQAAAYMzATQghQACfsgQiQACHdkwjQAAAZAAABCIAAAQ",
  "igABARCOAAABhQAAIscAABCGAAAQjgAAEJUAAQEQlwAAAYsAAAH/AP8A/wD/AP8A/wD/AP8A/wD/AP8AtwAAQosAAxmXZiCCAAMZl2YgjgAAAv8AxgACA/1A",
  "igADH//8MIIAAx///DCOAAEdoYgAAIaJAAEGUYUAAboQ/wChAAEREYMAAi3/94oAAh7/4YMABR7/4QAAVYUAAQhAhAACr/wghgACBv+QiAACDP2Wg2YCa//D",
  "/wCaAAEs3IPdBs3u7tzd3dyC/wCwiQACHv/hgwAGHv/iAALvcIQAAg37doJmDmn//8EkRERGZmZEb//7EIcAAAuI/wBw/wCZAAAIhIgDif//mIKIA4eId1CJ",
  "AAIO/+CDAAcO/+AADP/5EIMAAA2H/wH5j4j/AICDAAYDZDEQC//mg0QGTP/7YAVDIf8AlgAAEIUAAe/+hgAAQYQAACiDiAKf//mDiAef//mIz///04MAEB7/",
  "t3d3r/+Hd3MURERe//Y0gkQAEIMABgj//oAL/+GDAAcK//MAH//sMP8AlAABAbKEAAMC7/4QhAACGPoQgwAALIPMAt///YPMB9///czLu7u1gwAGHv9wAABf",
  "/oUAAi//oIgABgf++QAL/+GDAAYK//MAHv/z/wCVAAEC/oTdAt7//4XdAu//sYgAAg7/4YMAAg7/4YgABw3/gBAAb/4ghAACT/8wiAAGB/73AAv/+YOIBo3/",
  "8wAe/+L/AJUAAQj9hcwB//+FzAPf//wQhwACHv/hgwACHv/hiAAHDf9wAABf/hCEAAFf+okABgf++AAL//2DzAbf//MAHv/y/wCVAAFe+IQAAwHv/hCEAAN/",
  "/6YQhwACHv/hgwACHv/hiAAHDf9wAABf/hCEAAFv84kABgf+9wAL/+KDAAYK//MAHv/y/wCUAAIZ//eEAAMC7/4QhAABv/mJAAIe/+KDEQIu/+GIABIN/3AA",
  "AF/+EAAAWCAAf3AAAAqQhQAGB/73AAv/4oMABgr/8wAe//L/AJQAC6//9ACKmqqpAe/+EoKIA4QB/3CJAAMe///vgu4C///hiAATDf9wAABv/iAwAI/riM+Y",
  "iIiv+yCEAAYH/vcAC//igwAGCv/zAB7/8v8AkwASAe//sAGru7u6Ae/+A93d3NYF1IoACR7/9kj//1Ve//KIAAoN/4BJQF/+BfkAf4f/ANOEABEH/vcAC//9",
  "zd3d3N//8wAe//L/AJQAAn/7IIQAAwLv/hCDAAEBEIoACR//wAT//gAP/6GIABMN/4BP/M//rv/Cf/4yMiIiMp/+UYQABgf+9wAL//mDiAaN//MAHv/y/wCU",
  "AAsCIAAVZmZlZQHv/hGDVQAgiwAKGYYQBf/+EBZjAAOHABIN/4BP/pmZr//lf/4AA2QyAH/+hQAGB/73AAv/4YMABgr/8wAe//L/AJcAAD6D7gkR7/4E/v//",
  "73EghwACA6YQggACBP/+gwABT6GGABMN/4BP/AAADv8wf/4QCP/9MI/+EIQABgf+9wAL/+KDAAYK//MAHv/y/wCXAAABgxEDAv//EIMRAQrkhwACA//qgmYC",
  "af//gmYDZ+/9MIUAEw3/gE/8AAAe/zB//hAH/+IAf/4QhAAGB/73AAv/4oMRBhr/8wAe//L/AJYAAWgghAAB3bWEAAJ//3CGAAADjf8A9oUAEw3/gE/8AAAe",
  "/zB//hAH/9AAf/4QhAARB/73AAv//+////7///MAHv/y/wCWAAKf6naDZgF3ZYNmBGf///kQhQAPA//+VERESP/+VERERe//14UAEw3/gE/8AAAe/zB//hAH",
  "/9EAf/4QhAAGB/73AAv/9oNVBlz/8wAe//L/AJYAAI+P/wBAhQACA//+ggACBP/+gwAC7/9AhQATDf+AT/wAAB7/MH/+EAf/0AB//hCEAAYH/vcACutAgwAG",
  "CNlAAB7/8v8AlgADj++UVIdEBFSoRVRUhgAPA//+EAAABf/+EAAAAe//QIUAEw3/gE/8AAAe/zB//hAH/8AAf/4QhAAGB/73AAAQOYIAAFSDAAIe//L/AJYA",
  "Ao/vcIgAAgPtUIgADwP//hAAAAT//hAAAAHv/0CFABMN/4BP/AAAHv8wf/4QB//AAH/+EIQACwj++BERAt+yAACftYIRAh7/8v8AlgACj++AiBEDPv/5EIcA",
  "DwP//hAAAAT//hAAAAHv/0CFABMN/4BP/AAAHv8wf/4QCP+wAH/+EIQAAI+F/wP9QACPhf8A4v8AlgAEj+9wz++J/wCQhwAPA//+EAAABP/+EAAAAe//QIUA",
  "Ew3/gE/8AAAO/zB//hAI/7AAf/4QhAARXf/+qqqc//+gAI/vyaqqrv/y/wCWAAOP74A1ilUANYcADwP//iERERX//iERERLv/0CFABMN/4BP/VVVbv8wf/4Q",
  "Cf+gAH/+EIQAEQF+9AAABf/5AACP73AAAA//sf8AlgACn+9wiwABj6GGAAADhP8A74f/AECFAAMN/4BPhP8KMH/+EAr/kAB//hCFAA8DUAABBv/4AACP74AQ",
  "ABd1/wCXAAKf/2CKAAMG/vwwhQACA///glUCWP/+g1UC7/9AhQATDf+AT/x//i//MH/+EAv/cBB//hCJAAcE//gAAI/vcIIAAZ1Q/wCWAAKv/+yKzAPP///0",
  "hQACA//8ggACBP/+gwAC79gQhQATDf+AT/dv/hqUAH/+EA3/YAB//hCDAAB4hIgNi//4AACP/8iIiIv/+RD/AJUACL//qIjf/8iI64SIA6eId4OFAAICqWGC",
  "AAMF//4QggADQxAGQIQAEw3/gBQgb/4QAAB//hAv/zAAf/4QgwATrczO///Mzv/4AACP/+zMzM7//7D/AJUACM//IACP73AAbYMAAQTFjgADBf/+EIQAAV/m",
  "hAATDf9wAABv/hAAAH/+EF/+EAB//hCFABEF/vcABf/4AACP73AAAAX/+iD/AJUAD9/+EBCf74AQDsEBAABv/7ONAAID//6EAAMD7/+RgwASDf9wAABv/hAA",
  "AH//EI/7AACP+4YAEAf/9QAF//gAAI/vcAAABv/3/wCVABEC//oAAJ/vcAAE/CAAB////UCDAAADh4gDiv//mIOIBI7///0wggASDf9wAABv/hAAAI/8AN/6",
  "tiBJUIYAEAj/8wAF//gAAI/vcAAABv/4/wCVABEF//YAAJ/vcAAAn+YAn//qQhCDAAADh8wDzv//3IPMAMuCuwBQggARDf9wAABv/hAAADZBBf/Rj+owhwAQ",
  "Cv/QAAX/+AAAj+9wAAAG//j/AJUADwj/4gAAn++AEAAL/7v9piCOAAIE//6MABIN/4AAAG/+EAhwAAAL/2AH//kQhgAQHf+AAAX/+AAAj+9wAAAG//j/AJUA",
  "Dgz/kAAAn+9wAAAiz//5EI8AAwT//hCLABIN/3AAAG/+EE/4AABv+wAAn//ThgAQT/4gAAX/+AAAj+9wAAAG//j/AJUAED/+IAABz/+DaL2xG///63QQjQAD",
  "BP/+EIsAEy7/giIij/4z3/+RA+/SAAAL//4whQAQv/gAAAX/+AAAj+9wAAAG//j/AJUABJ/2AABtg/8DxgAAj4L/A+uXVCCKAAME//4QiwAEz//+//6E/wn1",
  "Lf0wAAAC7//RhAARBf/BAAAF//gAAI/vcAAABv/4/wCUAAUC76AAAJ+C/wC1ggABBM+D/wH9QIoAAwT//hCLAAw6/6NERDMzRDNDJN+ygwACT//2hAARLfwQ",
  "AAAF//gAAI/vcAAABv/4/wCUAAEJ+oIAAx7//7SEAAEFz4L/ALGLAAME//4QjAABbBCGAAF/+IQAAgn++oMAAgLfoYIADAX++AAAj+9wAAAF//j/AJQAAW+Q",
  "ggACCP+khgAEBJ7//hCLAAME//4QlAACXfowhAACAu/5gwABTtWDAAwF//gAAI//gAAABv/U/wCTAAEC1oMAAQLViAACAVnZjAACBO2klAACW9kwhgABbsKC",
  "AAIBxxCDAAwF7JIAAI7ZIAAAAmQQ/wCTAAEBEIQAABCKAAARjQAAEZUAAWYQhwAAAYsAABCCAAAB/wD/AP8A/wD/AP8A/wD/ANkA",
].join("");
