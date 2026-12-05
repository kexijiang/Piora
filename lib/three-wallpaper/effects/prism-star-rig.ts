import type * as THREE from "three";
import { artworkRadiusToWorld, artworkToWorld } from "../projection";
import type {
  CoverProjection,
  PrismStarRigConfig,
  ThreeNamespace,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const PRISM_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  void main() {
    vLocalPos = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PRISM_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  uniform float uTime;
  uniform float uEnergy;
  uniform float uFlash;
  uniform float uOpacity;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uHighlight;
  uniform vec3 uMoodAccent;

  void main() {
    vec3 N = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 V = normalize(vViewDir);
    float ndotv = abs(dot(N, V));
    float fresnel = pow(1.0 - clamp(ndotv, 0.0, 1.0), 2.05);

    float facetWave = 0.5 + 0.5 * sin(vLocalPos.x * 5.6 + vLocalPos.y * 4.9 + uTime * 1.9);
    float coreDist = length(vLocalPos.xy);
    float innerCore = exp(-coreDist * coreDist * 5.5);

    vec3 L = normalize(vec3(0.45, 0.72, 0.85));
    vec3 H = normalize(L + V);
    float facetLight = 0.37 + 0.63 * max(0.0, dot(N, L));
    float spec = pow(max(0.0, dot(N, H)), 18.0);
    vec3 prismHue = mix(uPrimary, uSecondary, facetWave);
    prismHue = mix(prismHue, uMoodAccent, 0.28 + 0.18 * uEnergy);
    vec3 color = mix(prismHue * facetLight, uHighlight, min(1.0, fresnel * 0.64 + innerCore * uFlash * 0.45));
    color += uHighlight * spec * (0.22 + uFlash * 0.44);

    float alpha = (0.65 + 0.25 * fresnel + 0.1 * innerCore) * uOpacity;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 1.0));
  }
`;

const RING_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RING_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform float uPhase;
  uniform float uOpacity;
  uniform vec3 uColorA;
  uniform vec3 uColorB;

  void main() {
    float across = sin(vUv.y * 3.14159265);
    across = pow(max(0.0, across), 1.4);

    float angle = vUv.x * 6.2831853;
    float arc1 = pow(0.5 + 0.5 * sin(angle - uTime + uPhase), 2.8);
    float arc2 = pow(0.5 + 0.5 * sin(angle * 2.0 + uTime * 0.85 + uPhase * 2.3), 3.6) * 0.62;
    float baseLine = 0.24;
    float intensity = clamp(baseLine + arc1 * 0.88 + arc2, 0.0, 1.0);

    vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(angle + uTime * 0.7));
    float alpha = across * intensity * uOpacity;
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const MAGIC_DISC_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uColorA;
  uniform vec3 uColorB;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float angle = atan(p.y, p.x);

    // Outer & inner concentric sacred-geometry astrolabe rings
    float ringOuter = exp(-pow((r - 0.88) / 0.018, 2.0));
    float ringMid = exp(-pow((r - 0.68) / 0.014, 2.0)) * 0.72;
    float ringInner = exp(-pow((r - 0.44) / 0.015, 2.0)) * 0.55;

    // Rotating 12-sector compass tick marks between inner and outer circle
    float ticks = pow(max(0.0, cos((angle + uTime * 0.35) * 12.0)), 14.0)
      * smoothstep(0.68, 0.72, r) * (1.0 - smoothstep(0.84, 0.88, r));

    // Rotating 4-pointed constellation diamond filigree
    float aRot = angle - uTime * 0.25;
    float starCurve = 0.56 + 0.20 * cos(aRot * 4.0);
    float filigree = exp(-pow((r - starCurve) / 0.018, 2.0)) * 0.65;

    // Travelling glow arc on outer ring
    float arcGlow = pow(0.5 + 0.5 * sin(angle - uTime * 1.1), 3.0);

    float pattern = clamp(ringOuter * (0.45 + 0.75 * arcGlow) + ringMid + ringInner + ticks * 0.85 + filigree, 0.0, 1.0);
    vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(angle * 2.0 + uTime * 0.6));
    float alpha = pattern * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const RAYS_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uColorA;
  uniform vec3 uColorB;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float angle = atan(p.y, p.x);

    float beamA = pow(0.5 + 0.5 * cos(angle * 4.0 + uTime * 0.45), 6.0);
    float beamB = pow(0.5 + 0.5 * cos(angle * 8.0 - uTime * 0.32 + 0.7), 10.0) * 0.65;
    float radialFade = (1.0 - smoothstep(0.08, 1.0, r)) * smoothstep(0.02, 0.18, r);

    vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(angle * 2.0 - uTime * 0.5));
    float alpha = (beamA + beamB) * radialFade * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const DUST_VERTEX = /* glsl */ `
  attribute float aPhase;
  attribute float aRadius;
  attribute float aSpeed;
  attribute float aTilt;
  attribute float aSize;

  uniform float uTime;
  uniform float uInwardPull;
  uniform float uScale;
  uniform float uPixelRatio;

  varying float vTwinkle;
  varying float vPhase;

  void main() {
    float angle = aPhase + uTime * aSpeed;
    float r = aRadius * mix(1.0, 0.58, uInwardPull * (0.5 + 0.5 * sin(uTime * 1.6 + aPhase)));
    float x = cos(angle) * r;
    float y = sin(angle) * r * cos(aTilt);
    float z = sin(angle) * r * sin(aTilt) + cos(angle * 2.0 + aPhase) * r * 0.16;

    vec4 mvPos = modelViewMatrix * vec4(vec3(x, y, z) * uScale, 1.0);
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = clamp(aSize * uPixelRatio * (10.0 / max(1.0, -mvPos.z)), 2.0, 26.0);
    vTwinkle = 0.45 + 0.55 * sin(uTime * (2.0 + aSpeed) + aPhase * 3.1);
    vPhase = aPhase;
  }
`;

const DUST_FRAGMENT = /* glsl */ `
  precision highp float;

  varying float vTwinkle;
  varying float vPhase;

  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uOpacity;

  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float glow = exp(-d * d * 16.0);
    float crossSpark = exp(-abs(p.x) * 20.0) * exp(-abs(p.y) * 5.0)
      + exp(-abs(p.y) * 20.0) * exp(-abs(p.x) * 5.0);
    float shape = clamp(glow * 0.85 + crossSpark * 0.42, 0.0, 1.0);
    vec3 col = mix(uColorA, uColorB, fract(vPhase * 0.618));
    gl_FragColor = vec4(col, shape * vTwinkle * uOpacity);
  }
`;

const BURST_VERTEX = /* glsl */ `
  attribute vec3 aVelocity;
  attribute float aSize;
  attribute float aSeed;

  uniform float uProgress;
  uniform float uScale;
  uniform float uPixelRatio;

  varying float vSeed;
  varying float vAlpha;

  void main() {
    float t = clamp(uProgress, 0.0, 1.0);
    float eased = 1.0 - pow(1.0 - t, 2.4);
    vec3 pos = aVelocity * eased * uScale;
    pos.y += t * t * 0.18 * uScale;
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;
    vAlpha = t > 0.001 && t < 0.999 ? sin(t * 3.14159265) : 0.0;
    gl_PointSize = vAlpha > 0.01 ? clamp(aSize * uPixelRatio * (0.65 + 0.65 * vAlpha), 2.0, 28.0) : 0.0;
    vSeed = aSeed;
  }
`;

const BURST_FRAGMENT = /* glsl */ `
  precision highp float;

  varying float vSeed;
  varying float vAlpha;

  uniform vec3 uColorA;
  uniform vec3 uColorB;

  void main() {
    if (vAlpha <= 0.005) discard;
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float core = exp(-d * d * 24.0);
    float spikes = exp(-abs(p.x) * 24.0) * exp(-abs(p.y) * 4.5)
      + exp(-abs(p.y) * 24.0) * exp(-abs(p.x) * 4.5);
    float shape = clamp(core + spikes * 0.75, 0.0, 1.0);
    vec3 col = mix(uColorA, uColorB, vSeed);
    gl_FragColor = vec4(mix(col, vec3(1.0), core * 0.6), shape * vAlpha * 0.92);
  }
`;

const STARLET_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const STARLET_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform vec3 uColor;
  uniform float uOpacity;

  void main() {
    vec2 p = vUv - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float core = exp(-d * d * 24.0);
    float spikes = exp(-abs(p.x) * 26.0) * exp(-abs(p.y) * 4.5)
      + exp(-abs(p.y) * 26.0) * exp(-abs(p.x) * 4.5);
    float alpha = clamp(core * 0.95 + spikes * 0.7, 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.62), alpha);
  }
`;

function createFourPointStarCrystalGeometry(THREE: ThreeNamespace): THREE.BufferGeometry {
  const outer = 1.0;
  const inner = 0.34;
  const depth = 0.3;

  const perimeter: [number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outer : inner;
    perimeter.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }

  const positions: number[] = [];
  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  const frontApex: [number, number, number] = [0, 0, depth];
  const backApex: [number, number, number] = [0, 0, -depth];

  for (let i = 0; i < 8; i++) {
    const curr = perimeter[i];
    const next = perimeter[(i + 1) % 8];
    pushTri(frontApex, [curr[0], curr[1], 0], [next[0], next[1], 0]);
    pushTri(backApex, [next[0], next[1], 0], [curr[0], curr[1], 0]);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function createOrbitalRibbonGeometry(
  THREE: ThreeNamespace,
  radius: number,
  halfWidth: number,
  segments = 72,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const angle = u * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rIn = radius - halfWidth;
    const rOut = radius + halfWidth;

    positions.push(cos * rIn, sin * rIn, 0);
    uvs.push(u, 0);
    positions.push(cos * rOut, sin * rOut, 0);
    uvs.push(u, 1);

    if (i < segments) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

const RING_LAYOUTS = [
  { radiusScale: 1.0, tiltX: 1.08, tiltY: 0.34, tiltZ: -0.22, speed: 0.82, phase: 0.0 },
  { radiusScale: 1.24, tiltX: -0.94, tiltY: 0.56, tiltZ: 0.44, speed: -0.62, phase: 2.1 },
  { radiusScale: 1.50, tiltX: 0.42, tiltY: -1.12, tiltZ: 0.18, speed: 0.48, phase: 4.3 },
] as const;

const MICRO_CRYSTAL_ORBITS = [
  { radiusScale: 1.38, yBias: 0.32, speed: 0.55, phase: 0.4, tilt: 0.48, sizeScale: 0.22 },
  { radiusScale: 1.62, yBias: -0.24, speed: -0.44, phase: 2.1, tilt: -0.58, sizeScale: 0.18 },
  { radiusScale: 1.85, yBias: 0.48, speed: 0.38, phase: 3.9, tilt: 0.72, sizeScale: 0.16 },
  { radiusScale: 1.48, yBias: -0.42, speed: -0.52, phase: 5.2, tilt: -0.35, sizeScale: 0.20 },
] as const;

const MAX_COMPANION_STARLETS = 5;

export function createPrismStarRigEffect(config: PrismStarRigConfig): ThreeWallpaperEffectPlugin {
  const richShowcase = config.richShowcase !== false;

  let root: THREE.Group | null = null;
  let crystalMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let cageLines: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial> | null = null;
  let haloSprite: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let raysMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let magicDiscMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let ringMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  let microCrystals: THREE.Mesh<THREE.OctahedronGeometry, THREE.ShaderMaterial>[] = [];
  let dustPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let burstPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let starletMeshes: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  let sceneRef: THREE.Scene | null = null;
  let orbitPhase = 0;
  let coreRadiusWorld = 0.5;
  let ringRadiusWorld = 1.0;

  function syncProjection(projection: CoverProjection) {
    if (!root) return;
    const [wx, wy, wz] = artworkToWorld(projection, config.anchor[0], config.anchor[1], 0.16);
    root.position.set(wx, wy, wz);
    coreRadiusWorld = artworkRadiusToWorld(projection, config.coreRadiusPx, 0.16);
    ringRadiusWorld = artworkRadiusToWorld(projection, config.ringRadiusPx, 0.16);

    if (crystalMesh) crystalMesh.scale.setScalar(coreRadiusWorld);
    if (cageLines) cageLines.scale.setScalar(coreRadiusWorld * 1.18);
    if (haloSprite) haloSprite.scale.setScalar(coreRadiusWorld * 2.4);
    if (raysMesh) raysMesh.scale.setScalar(ringRadiusWorld * 3.0);
    if (magicDiscMesh) magicDiscMesh.scale.setScalar(ringRadiusWorld * 2.55);

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    if (dustPoints) {
      dustPoints.material.uniforms.uScale.value = ringRadiusWorld;
      dustPoints.material.uniforms.uPixelRatio.value = dpr;
    }
    if (burstPoints) {
      burstPoints.material.uniforms.uScale.value = ringRadiusWorld * 2.3;
      burstPoints.material.uniforms.uPixelRatio.value = dpr;
    }
  }

  return {
    id: "prism-star-rig",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      root = new ctx.THREE.Group();
      root.renderOrder = 2;

      // 1. Volumetric rotating starburst light rays behind prism
      if (richShowcase) {
        const raysGeo = new ctx.THREE.PlaneGeometry(1, 1);
        const raysMat = new ctx.THREE.ShaderMaterial({
          vertexShader: RING_VERTEX,
          fragmentShader: RAYS_FRAGMENT,
          transparent: true,
          depthWrite: false,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uTime: { value: 0 },
            uOpacity: { value: 0 },
            uColorA: { value: new ctx.THREE.Vector3(...config.primaryColor) },
            uColorB: { value: new ctx.THREE.Vector3(...config.highlightColor) },
          },
        });
        raysMesh = new ctx.THREE.Mesh(raysGeo, raysMat);
        raysMesh.position.z = -0.06;
        raysMesh.renderOrder = 1;
        root.add(raysMesh);

        // 2. Tilted 3D Starlight Magic Circle / Constellation Disc
        const discGeo = new ctx.THREE.PlaneGeometry(1, 1);
        const discMat = new ctx.THREE.ShaderMaterial({
          vertexShader: RING_VERTEX,
          fragmentShader: MAGIC_DISC_FRAGMENT,
          transparent: true,
          depthWrite: false,
          side: ctx.THREE.DoubleSide,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uTime: { value: 0 },
            uOpacity: { value: 0 },
            uColorA: { value: new ctx.THREE.Vector3(...config.primaryColor) },
            uColorB: { value: new ctx.THREE.Vector3(...config.highlightColor) },
          },
        });
        magicDiscMesh = new ctx.THREE.Mesh(discGeo, discMat);
        magicDiscMesh.position.z = -0.04;
        magicDiscMesh.rotation.set(0.52, -0.34, 0.15);
        magicDiscMesh.renderOrder = 1;
        root.add(magicDiscMesh);
      }

      // 3. Soft starlight glow sprite behind crystal
      const haloGeo = new ctx.THREE.PlaneGeometry(1, 1);
      const haloMat = new ctx.THREE.ShaderMaterial({
        vertexShader: STARLET_VERTEX,
        fragmentShader: STARLET_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: ctx.THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new ctx.THREE.Vector3(...config.primaryColor) },
          uOpacity: { value: 0.22 },
        },
      });
      haloSprite = new ctx.THREE.Mesh(haloGeo, haloMat);
      haloSprite.position.z = -0.02;
      haloSprite.renderOrder = 1;
      root.add(haloSprite);

      // 4. 3D Faceted Four-Pointed Star Crystal + Counter-Rotating Wireframe Crystal Cage
      const crystalGeo = createFourPointStarCrystalGeometry(ctx.THREE);
      const crystalMat = new ctx.THREE.ShaderMaterial({
        vertexShader: PRISM_VERTEX,
        fragmentShader: PRISM_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: ctx.THREE.DoubleSide,
        forceSinglePass: true,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.25 },
          uFlash: { value: 0 },
          uOpacity: { value: 0.48 },
          uPrimary: { value: new ctx.THREE.Vector3(...config.primaryColor) },
          uSecondary: { value: new ctx.THREE.Vector3(...config.secondaryColor) },
          uHighlight: { value: new ctx.THREE.Vector3(...config.highlightColor) },
          uMoodAccent: { value: new ctx.THREE.Vector3(...config.primaryColor) },
        },
      });
      crystalMesh = new ctx.THREE.Mesh(crystalGeo, crystalMat);
      crystalMesh.renderOrder = 3;
      root.add(crystalMesh);

      if (richShowcase) {
        const cageGeo = new ctx.THREE.EdgesGeometry(crystalGeo, 12);
        const cageMat = new ctx.THREE.LineBasicMaterial({
          color: new ctx.THREE.Color(...config.highlightColor),
          transparent: true,
          opacity: 0,
          blending: ctx.THREE.AdditiveBlending,
          depthWrite: false,
        });
        cageLines = new ctx.THREE.LineSegments(cageGeo, cageMat);
        cageLines.renderOrder = 4;
        root.add(cageLines);
      }

      // 5. Tilted 3D Astrolabe Orbital Rings
      const ringCount = config.ringCount ?? 3;
      ringMeshes = [];
      for (let i = 0; i < ringCount; i++) {
        const layout = RING_LAYOUTS[i];
        const ringGeo = createOrbitalRibbonGeometry(ctx.THREE, 1.0, 0.025, 72);
        const ringMat = new ctx.THREE.ShaderMaterial({
          vertexShader: RING_VERTEX,
          fragmentShader: RING_FRAGMENT,
          transparent: true,
          depthWrite: false,
          side: ctx.THREE.DoubleSide,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uTime: { value: 0 },
            uPhase: { value: layout.phase },
            uOpacity: { value: i < 2 ? 0.56 : 0.0 },
            uColorA: { value: new ctx.THREE.Vector3(...config.primaryColor) },
            uColorB: { value: new ctx.THREE.Vector3(...config.highlightColor) },
          },
        });
        const ring = new ctx.THREE.Mesh(ringGeo, ringMat);
        ring.rotation.set(layout.tiltX, layout.tiltY, layout.tiltZ);
        ring.renderOrder = 2;
        root.add(ring);
        ringMeshes.push(ring);
      }

      // 6. Real 3D Tumbling Octahedron Micro-Crystals orbiting in 3D space
      microCrystals = [];
      if (richShowcase) {
        for (let i = 0; i < MICRO_CRYSTAL_ORBITS.length; i++) {
          const mGeo = new ctx.THREE.OctahedronGeometry(1.0, 0);
          const mMat = new ctx.THREE.ShaderMaterial({
            vertexShader: PRISM_VERTEX,
            fragmentShader: PRISM_FRAGMENT,
            transparent: true,
            depthWrite: false,
            side: ctx.THREE.DoubleSide,
            blending: ctx.THREE.AdditiveBlending,
            uniforms: {
              uTime: { value: i * 1.4 },
              uEnergy: { value: 0.3 },
              uOpacity: { value: 0 },
              uPrimary: { value: new ctx.THREE.Vector3(...config.secondaryColor) },
              uSecondary: { value: new ctx.THREE.Vector3(...config.primaryColor) },
              uHighlight: { value: new ctx.THREE.Vector3(...config.highlightColor) },
              uMoodAccent: { value: new ctx.THREE.Vector3(...config.primaryColor) },
            },
          });
          const mesh = new ctx.THREE.Mesh(mGeo, mMat);
          mesh.renderOrder = 4;
          root.add(mesh);
          microCrystals.push(mesh);
        }
      }

      // 7. Orbiting Palm Stardust Halo
      const dustCount = config.dustCount ?? 36;
      const dustPositions = new Float32Array(dustCount * 3);
      const phases = new Float32Array(dustCount);
      const radii = new Float32Array(dustCount);
      const speeds = new Float32Array(dustCount);
      const tilts = new Float32Array(dustCount);
      const sizes = new Float32Array(dustCount);
      for (let i = 0; i < dustCount; i++) {
        const s1 = fract(Math.sin(i * 12.9898 + 1.7) * 43758.5453);
        const s2 = fract(Math.sin(i * 78.233 + 3.1) * 29431.1234);
        const s3 = fract(Math.sin(i * 39.425 + 6.9) * 19384.4211);
        phases[i] = s1 * Math.PI * 2;
        radii[i] = 0.72 + s2 * 1.05;
        speeds[i] = (0.30 + s3 * 0.56) * (i % 2 === 0 ? 1 : -1);
        tilts[i] = (s2 - 0.5) * 1.45;
        sizes[i] = 4.5 + s3 * 8.0;
      }
      const dustGeo = new ctx.THREE.BufferGeometry();
      dustGeo.setAttribute("position", new ctx.THREE.BufferAttribute(dustPositions, 3));
      dustGeo.setAttribute("aPhase", new ctx.THREE.BufferAttribute(phases, 1));
      dustGeo.setAttribute("aRadius", new ctx.THREE.BufferAttribute(radii, 1));
      dustGeo.setAttribute("aSpeed", new ctx.THREE.BufferAttribute(speeds, 1));
      dustGeo.setAttribute("aTilt", new ctx.THREE.BufferAttribute(tilts, 1));
      dustGeo.setAttribute("aSize", new ctx.THREE.BufferAttribute(sizes, 1));

      const dustMat = new ctx.THREE.ShaderMaterial({
        vertexShader: DUST_VERTEX,
        fragmentShader: DUST_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: ctx.THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
              uFlash: { value: 0 },
          uInwardPull: { value: 0 },
          uScale: { value: 1 },
          uPixelRatio: { value: 1 },
          uColorA: { value: new ctx.THREE.Vector3(...config.highlightColor) },
          uColorB: { value: new ctx.THREE.Vector3(...config.secondaryColor) },
          uOpacity: { value: 0.75 },
        },
      });
      dustPoints = new ctx.THREE.Points(dustGeo, dustMat);
      dustPoints.frustumCulled = false;
      dustPoints.renderOrder = 4;
      root.add(dustPoints);

      // 8. 3D Click / Completion Starburst Particle Shower
      if (richShowcase) {
        const burstCount = 28;
        const bPos = new Float32Array(burstCount * 3);
        const bVel = new Float32Array(burstCount * 3);
        const bSize = new Float32Array(burstCount);
        const bSeed = new Float32Array(burstCount);
        for (let i = 0; i < burstCount; i++) {
          const theta = (i / burstCount) * Math.PI * 2 + fract(Math.sin(i * 19.3) * 1234.5) * 0.25;
          const phi = (fract(Math.sin(i * 73.1) * 4321.1) - 0.5) * 1.1;
          const spd = 0.55 + fract(Math.sin(i * 47.7) * 9876.5) * 0.75;
          bVel[i * 3] = Math.cos(theta) * Math.cos(phi) * spd;
          bVel[i * 3 + 1] = Math.sin(theta) * Math.cos(phi) * spd;
          bVel[i * 3 + 2] = Math.sin(phi) * spd * 0.65;
          bSize[i] = 7.0 + fract(Math.sin(i * 31.7) * 2468.1) * 9.0;
          bSeed[i] = fract(i * 0.381966);
        }
        const burstGeo = new ctx.THREE.BufferGeometry();
        burstGeo.setAttribute("position", new ctx.THREE.BufferAttribute(bPos, 3));
        burstGeo.setAttribute("aVelocity", new ctx.THREE.BufferAttribute(bVel, 3));
        burstGeo.setAttribute("aSize", new ctx.THREE.BufferAttribute(bSize, 1));
        burstGeo.setAttribute("aSeed", new ctx.THREE.BufferAttribute(bSeed, 1));
        const burstMat = new ctx.THREE.ShaderMaterial({
          vertexShader: BURST_VERTEX,
          fragmentShader: BURST_FRAGMENT,
          transparent: true,
          depthWrite: false,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uProgress: { value: 0 },
            uScale: { value: 1 },
            uPixelRatio: { value: 1 },
            uColorA: { value: new ctx.THREE.Vector3(...config.highlightColor) },
            uColorB: { value: new ctx.THREE.Vector3(...config.secondaryColor) },
          },
        });
        burstPoints = new ctx.THREE.Points(burstGeo, burstMat);
        burstPoints.frustumCulled = false;
        burstPoints.renderOrder = 5;
        root.add(burstPoints);
      }

      // 9. Companion Starlets (2 ambient pearls + up to 5 bright subagent satellites)
      starletMeshes = [];
      for (let i = 0; i < MAX_COMPANION_STARLETS; i++) {
        const sGeo = new ctx.THREE.PlaneGeometry(1, 1);
        const sMat = new ctx.THREE.ShaderMaterial({
          vertexShader: STARLET_VERTEX,
          fragmentShader: STARLET_FRAGMENT,
          transparent: true,
          depthWrite: false,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uColor: { value: new ctx.THREE.Vector3(...config.highlightColor) },
            uOpacity: { value: 0 },
          },
        });
        const mesh = new ctx.THREE.Mesh(sGeo, sMat);
        mesh.renderOrder = 4;
        root.add(mesh);
        starletMeshes.push(mesh);
      }

      ctx.scene.add(root);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!root || !crystalMesh || !haloSprite || !dustPoints) return;

      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.45);
      orbitPhase += frame.delta * frame.mood.orbitSpeed;

      const [baseX, baseY, baseZ] = artworkToWorld(frame.projection, config.anchor[0], config.anchor[1], 0.16);
      // Pointer proximity to the palm star triggers a crisp, rhythmic harmonic flare
      const ptrWorldX = frame.pointerX * 0.5 * frame.projection.worldWidth;
      const ptrWorldY = -frame.pointerY * 0.5 * frame.projection.worldHeight;
      const ptrDist = Math.hypot(ptrWorldX - baseX, ptrWorldY - baseY);
      const proximity = frame.pointerActive * Math.max(0, 1 - ptrDist / Math.max(0.5, ringRadiusWorld * 3.2));
      const harmonicBoost = proximity * proximity * 0.55;

      const hoverY = Math.sin(frame.elapsed * 1.55) * coreRadiusWorld * 0.11;
      const greetWave = frame.mood.greetSpin > 0 ? Math.sin(frame.mood.greetSpin * Math.PI) : 0;
      const pulseWave = frame.mood.ripple > 0 ? Math.sin(frame.mood.ripple * Math.PI) : 0;
      const accentBurst = Math.max(greetWave, pulseWave * 0.85, harmonicBoost);

      root.position.set(
        baseX - frame.mood.typingTilt * coreRadiusWorld * 0.12,
        baseY + hoverY + greetWave * coreRadiusWorld * 0.18,
        baseZ,
      );

      const targetRotY = frame.pointerX * 0.28 * frame.pointerActive - frame.mood.typingTilt * 0.24;
      const targetRotX = frame.pointerY * 0.18 * frame.pointerActive;
      root.rotation.y = targetRotY;
      root.rotation.x = targetRotX;

      const spinBurst = frame.mood.greetSpin > 0
        ? (1 - Math.cos(frame.mood.greetSpin * Math.PI)) * Math.PI
        : 0;
      crystalMesh.rotation.z = Math.sin(frame.elapsed * 0.72) * 0.16 + spinBurst;
      crystalMesh.rotation.y = orbitPhase * 0.54 + spinBurst * 0.5 + proximity * 0.45;
      crystalMesh.rotation.x = Math.sin(frame.elapsed * 0.95) * 0.18;

      const crystalPulse = 1.0 + 0.06 * Math.sin(frame.elapsed * 2.2) + 0.10 * frame.mood.energy + 0.14 * accentBurst;
      crystalMesh.scale.setScalar(coreRadiusWorld * crystalPulse);
      crystalMesh.material.uniforms.uTime.value = frame.elapsed;
      crystalMesh.material.uniforms.uEnergy.value = Math.min(1, frame.mood.energy + harmonicBoost);
      crystalMesh.material.uniforms.uFlash.value = accentBurst;
      crystalMesh.material.uniforms.uOpacity.value = (0.82 + 0.15 * accentBurst) * intro;
      crystalMesh.material.uniforms.uMoodAccent.value.set(
        frame.mood.accentR,
        frame.mood.accentG,
        frame.mood.accentB,
      );

      if (cageLines) {
        cageLines.rotation.set(
          -crystalMesh.rotation.x * 0.8,
          -orbitPhase * 0.42 - spinBurst * 0.4,
          Math.PI / 4 + Math.cos(frame.elapsed * 0.6) * 0.12,
        );
        cageLines.scale.setScalar(coreRadiusWorld * (1.16 + 0.14 * frame.mood.energy + 0.20 * accentBurst));
        cageLines.material.opacity = (0.28 + 0.34 * frame.mood.energy + 0.34 * accentBurst) * intro;
      }

      if (raysMesh) {
        raysMesh.rotation.z = orbitPhase * 0.18;
        raysMesh.scale.setScalar(ringRadiusWorld * (2.6 + 0.75 * frame.mood.energy + 0.95 * accentBurst));
        raysMesh.material.uniforms.uTime.value = frame.elapsed;
        raysMesh.material.uniforms.uColorA.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
        raysMesh.material.uniforms.uOpacity.value = (0.07 + 0.13 * frame.mood.energy + 0.42 * accentBurst) * intro;
      }

      if (magicDiscMesh) {
        magicDiscMesh.rotation.set(
          0.54 + frame.pointerY * frame.pointerActive * 0.15,
          -0.36 + frame.pointerX * frame.pointerActive * 0.18,
          orbitPhase * 0.14,
        );
        magicDiscMesh.scale.setScalar(ringRadiusWorld * (2.25 + 0.35 * frame.mood.ringExpansion + 0.26 * accentBurst));
        magicDiscMesh.material.uniforms.uTime.value = orbitPhase * 0.9;
        magicDiscMesh.material.uniforms.uColorA.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
        magicDiscMesh.material.uniforms.uOpacity.value = (0.24 + 0.28 * frame.mood.energy + 0.24 * accentBurst) * intro;
      }

      haloSprite.scale.setScalar(coreRadiusWorld * (2.25 + 0.48 * frame.mood.energy + 0.55 * greetWave));
      haloSprite.material.uniforms.uColor.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
      haloSprite.material.uniforms.uOpacity.value = (0.10 + 0.10 * frame.mood.energy + 0.20 * accentBurst) * intro;

      ringMeshes.forEach((ring, i) => {
        const layout = RING_LAYOUTS[i];
        const expand = 1.0 + frame.mood.ringExpansion * (0.09 + i * 0.08) + greetWave * 0.14;
        ring.scale.setScalar(ringRadiusWorld * layout.radiusScale * expand);
        ring.rotation.set(
          layout.tiltX + Math.sin(frame.elapsed * 0.48 + i) * 0.09,
          layout.tiltY + Math.cos(frame.elapsed * 0.40 + i * 1.4) * 0.11,
          layout.tiltZ + orbitPhase * layout.speed * 0.38,
        );
        ring.material.uniforms.uTime.value = orbitPhase * layout.speed * 1.9;
        ring.material.uniforms.uColorA.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
        const thirdRingFactor = i === 2 ? Math.max(0.28, Math.min(1, frame.mood.ringExpansion * 1.25)) : 1.0;
        ring.material.uniforms.uOpacity.value = (0.48 + 0.30 * frame.mood.energy) * thirdRingFactor * intro;
      });

      // Update orbiting 3D tumbling octahedron micro-crystals
      microCrystals.forEach((mesh, i) => {
        const spec = MICRO_CRYSTAL_ORBITS[i];
        const angle = orbitPhase * spec.speed + spec.phase;
        const r = ringRadiusWorld * spec.radiusScale * (1.0 + 0.14 * frame.mood.ringExpansion);
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r * Math.cos(spec.tilt) + ringRadiusWorld * spec.yBias;
        const z = Math.sin(angle) * r * Math.sin(spec.tilt);
        mesh.position.set(x, y, z);
        mesh.rotation.set(
          frame.elapsed * (0.9 + i * 0.2),
          frame.elapsed * (1.2 - i * 0.15),
          frame.elapsed * 0.5,
        );
        mesh.scale.set(
          coreRadiusWorld * spec.sizeScale * 0.72,
          coreRadiusWorld * spec.sizeScale * 1.35,
          coreRadiusWorld * spec.sizeScale * 0.72,
        );
        mesh.material.uniforms.uTime.value = frame.elapsed + i;
        mesh.material.uniforms.uEnergy.value = frame.mood.energy;
        mesh.material.uniforms.uMoodAccent.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
        mesh.material.uniforms.uOpacity.value = (0.42 + 0.32 * frame.mood.energy) * intro;
      });

      dustPoints.material.uniforms.uTime.value = orbitPhase * 0.9;
      dustPoints.material.uniforms.uInwardPull.value = frame.mood.inwardPull;
      dustPoints.material.uniforms.uOpacity.value = (0.64 + 0.30 * frame.mood.energy) * intro;

      if (burstPoints) {
        const burstProgress = Math.max(frame.mood.greetSpin, frame.mood.ripple);
        burstPoints.material.uniforms.uProgress.value = burstProgress;
      }

      const activeSubagents = frame.mood.companionCount;
      starletMeshes.forEach((starlet, i) => {
        const ringIdx = i % Math.max(1, ringMeshes.length);
        const layout = RING_LAYOUTS[ringIdx];
        const angle = orbitPhase * (1.02 + i * 0.18) + (i * Math.PI * 2) / MAX_COMPANION_STARLETS;
        const r = ringRadiusWorld * layout.radiusScale * (1.03 + frame.mood.ringExpansion * 0.12);
        const lx = Math.cos(angle) * r;
        const ly = Math.sin(angle) * r;
        const cosX = Math.cos(layout.tiltX);
        const sinX = Math.sin(layout.tiltX);
        const cosY = Math.cos(layout.tiltY);
        const sinY = Math.sin(layout.tiltY);
        const y1 = ly * cosX;
        const z1 = ly * sinX;
        const x2 = lx * cosY + z1 * sinY;
        const z2 = -lx * sinY + z1 * cosY;
        starlet.position.set(x2, y1, z2);

        const isAmbientPearl = i < 2;
        const subagentWeight = clamp01(activeSubagents - i);
        const opacity = Math.max(isAmbientPearl ? 0.5 : 0, subagentWeight * 0.95) * intro;
        const size = coreRadiusWorld * (isAmbientPearl && subagentWeight < 0.1 ? 0.34 : 0.52);
        starlet.scale.setScalar(size);
        starlet.material.uniforms.uOpacity.value = opacity;
        starlet.material.uniforms.uColor.value.set(
          subagentWeight > 0.2 ? frame.mood.accentR : config.highlightColor[0],
          subagentWeight > 0.2 ? frame.mood.accentG : config.highlightColor[1],
          subagentWeight > 0.2 ? frame.mood.accentB : config.highlightColor[2],
        );
      });
    },
    dispose() {
      if (root) sceneRef?.remove(root);
      crystalMesh?.geometry.dispose();
      crystalMesh?.material.dispose();
      cageLines?.geometry.dispose();
      cageLines?.material.dispose();
      haloSprite?.geometry.dispose();
      haloSprite?.material.dispose();
      raysMesh?.geometry.dispose();
      raysMesh?.material.dispose();
      magicDiscMesh?.geometry.dispose();
      magicDiscMesh?.material.dispose();
      for (const ring of ringMeshes) {
        ring.geometry.dispose();
        ring.material.dispose();
      }
      for (const micro of microCrystals) {
        micro.geometry.dispose();
        micro.material.dispose();
      }
      dustPoints?.geometry.dispose();
      dustPoints?.material.dispose();
      burstPoints?.geometry.dispose();
      burstPoints?.material.dispose();
      for (const starlet of starletMeshes) {
        starlet.geometry.dispose();
        starlet.material.dispose();
      }
      root = null;
      crystalMesh = null;
      cageLines = null;
      haloSprite = null;
      raysMesh = null;
      magicDiscMesh = null;
      ringMeshes = [];
      microCrystals = [];
      dustPoints = null;
      burstPoints = null;
      starletMeshes = [];
      sceneRef = null;
    },
  };
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}
