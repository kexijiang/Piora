export const SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME = "piora-starlight-prism-sample.js";

/**
 * Ready-to-import example custom Three.js overlay script for Piora.
 * Runs inside an opaque-origin sandboxed Dedicated Worker with OffscreenCanvas.
 * Overlays cleanly on top of the current character portrait while keeping the
 * left-center reading area calm and readable.
 */
export const SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE = `// Piora 自定义 Three.js 舞台特效示例（运行于沙箱 Worker + OffscreenCanvas）
// 约定：默认导出 createEffect(ctx)，返回 { resize, update, onGreet }
// 使用 ctx.THREE 访问 Piora 随应用提供的 Three.js。

export default function createEffect(ctx) {
  const { THREE, canvas, width, height, dpr, accentColor } = ctx;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
  });
  renderer.setPixelRatio(Math.min(dpr || 1, 1.5));
  renderer.setSize(width, height, false);
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, width / Math.max(1, height), 0.1, 40);
  camera.position.set(0, 0, 10);

  // 将主体特效放在右侧人物与边缘区域，保留左侧正文阅读区清爽可读
  const rig = new THREE.Group();
  rig.position.set(2.3, 0.35, 0);
  scene.add(rig);

  const primary = new THREE.Color(accentColor[0], accentColor[1], accentColor[2]);
  const highlight = new THREE.Color(0xf8de9c);

  // 1. 半透明扭结星环
  const knotGeo = new THREE.TorusKnotGeometry(0.95, 0.032, 96, 12, 2, 3);
  const knotMat = new THREE.MeshBasicMaterial({
    color: primary,
    transparent: true,
    opacity: 0.42,
    wireframe: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const knot = new THREE.Mesh(knotGeo, knotMat);
  rig.add(knot);

  // 2. 绕行微光星尘粒子
  const count = 48;
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const r = 1.2 + (i % 5) * 0.24;
    positions[i * 3] = Math.cos(a) * r;
    positions[i * 3 + 1] = Math.sin(a) * r * 0.72;
    positions[i * 3 + 2] = Math.sin(a * 2) * 0.45;
    phases[i] = a;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const dustMat = new THREE.PointsMaterial({
    color: highlight,
    size: 0.08,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const dust = new THREE.Points(dustGeo, dustMat);
  rig.add(dust);

  let spinBoost = 0;

  return {
    resize(nextWidth, nextHeight, nextDpr) {
      renderer.setPixelRatio(Math.min(nextDpr || 1, 1.5));
      renderer.setSize(nextWidth, nextHeight, false);
      camera.aspect = nextWidth / Math.max(1, nextHeight);
      camera.updateProjectionMatrix();
      rig.position.x = Math.min(2.6, Math.max(1.2, camera.aspect * 1.45));
    },
    onGreet() {
      spinBoost = 1.0;
    },
    update(frame) {
      spinBoost = Math.max(0, spinBoost - frame.delta * 1.1);
      const speed = 0.55 + frame.energy * 1.2 + spinBoost * 2.4;

      knot.rotation.x += frame.delta * 0.42 * speed;
      knot.rotation.y += frame.delta * 0.65 * speed;
      const scale = 1.0 + frame.energy * 0.16 + Math.sin(frame.elapsed * 2.0) * 0.04 + spinBoost * 0.18;
      knot.scale.setScalar(scale);
      knotMat.opacity = 0.32 + frame.energy * 0.34 + spinBoost * 0.24;

      dust.rotation.z -= frame.delta * 0.38 * speed;
      dust.rotation.x = frame.pointerY * frame.pointerActive * 0.35;
      dust.rotation.y = frame.pointerX * frame.pointerActive * 0.45;

      rig.position.y = 0.35 + Math.sin(frame.elapsed * 1.3) * 0.12;
      renderer.render(scene, camera);
    },
  };
}
`;

export const CUSTOM_THREE_SCRIPT_API_GUIDE_ZH = `入口约定：export default function createEffect(ctx)
• ctx 字段：THREE（本地内置固定版本）、canvas（OffscreenCanvas）、width、height、dpr、isDark、accentColor ([r,g,b])、reducedMotion
• 返回生命周期：{ resize?(w, h, dpr), update(frame), onGreet?() }
• frame 字段：elapsed、delta、width、height、pointerX (-1..1)、pointerY (-1..1)、pointerActive (0..1)、mood ("idle"|"waiting"|"running"|"review"|"completed"|"failed")、directorState、energy (0..1)、companionCount (0..5)、ripple (0..1)、paused
• 沙箱：脚本由独立 Worker 执行。通过 ctx.THREE 使用内置库，贴图可由脚本生成。停用或超时时会终止 Worker 并释放画布。`;

export const CUSTOM_THREE_SCRIPT_API_GUIDE_EN = `Entry contract: export default function createEffect(ctx)
• ctx: THREE (bundled local fixed version), canvas (OffscreenCanvas), width, height, dpr, isDark, accentColor ([r,g,b]), reducedMotion
• Return lifecycle: { resize?(w, h, dpr), update(frame), onGreet?() }
• frame: elapsed, delta, width, height, pointerX (-1..1), pointerY (-1..1), pointerActive (0..1), mood, directorState, energy (0..1), companionCount (0..5), ripple (0..1), paused
• Sandbox: use ctx.THREE to access the bundled library and generate any textures within the worker. Disabling the effect or hitting a timeout terminates the worker and releases its canvas.`;
