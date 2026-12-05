import type * as THREE from "three";
import { createCharacterMesh } from "../../character-wallpaper-mesh";
import type { CharacterWallpaperRig, Region } from "../../character-wallpaper-rigs";
import { artworkRadiusToWorld, artworkToViewportUv, computeArtworkUvCrop } from "../projection";
import type {
  CoverProjection,
  ThreeNamespace,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const TAU = Math.PI * 2;

const BACKDROP_VERTEX = /* glsl */ `
  attribute vec2 aArtworkPos;
  attribute vec4 aWeights; // head, chest, loose hair/tail A, loose hair/tail B

  uniform vec2 uImageSize;
  uniform vec2 uCropOrigin;     // cropLeft, cropTop in artwork px
  uniform vec2 uVisibleSize;    // visibleWidth, visibleHeight in artwork px
  uniform vec2 uWorldSize;      // worldWidth, worldHeight at z = 0
  uniform vec2 uParallaxUv;     // subtle damped UV shift
  uniform float uZoom;          // slight overscan during parallax

  // Natural character breathing + rigid head follow + hair/tail wind sway (zero fake blinking)
  uniform float uMotionAmount;
  uniform vec2 uHeadPivot;
  uniform vec2 uTurn;           // cos(angle), sin(angle)
  uniform vec2 uLift;           // headLiftPx, chestLiftPx
  uniform vec2 uLean;           // headLeanPx, chestLeanPx
  uniform vec2 uSway;           // swayAngleA, swayAngleB
  uniform vec4 uRoots;          // rootA.xy, rootB.xy

  varying vec2 vArtworkUv;
  varying vec2 vScreenUv;

  vec2 swing(vec2 root, float angle) {
    vec2 arm = aArtworkPos - root;
    return vec2(-arm.y, arm.x) * angle;
  }

  void main() {
    // Original artwork texture UV (Three.js Texture has flipY = true)
    vArtworkUv = vec2(aArtworkPos.x / uImageSize.x, 1.0 - aArtworkPos.y / uImageSize.y);

    vec2 posed = aArtworkPos;
    if (uMotionAmount > 0.0001) {
      vec2 arm = aArtworkPos - uHeadPivot;
      mat2 rot = mat2(uTurn.x, uTurn.y, -uTurn.y, uTurn.x);
      posed += aWeights.x * (rot * arm - arm) * uMotionAmount;
      posed.y -= dot(aWeights.xy, uLift) * uMotionAmount;
      posed.x += dot(aWeights.xy, uLean) * uMotionAmount;
      posed += aWeights.z * swing(uRoots.xy, uSway.x) * uMotionAmount;
      posed += aWeights.w * swing(uRoots.zw, uSway.y) * uMotionAmount;
    }

    // Map posed artwork pixel to normalized screen UV (bottom-left origin)
    vec2 topDownUv = (posed - uCropOrigin) / uVisibleSize;
    vec2 screenUv = vec2(topDownUv.x, 1.0 - topDownUv.y);
    screenUv = (screenUv - 0.5) * uZoom + 0.5 - uParallaxUv;
    vScreenUv = screenUv;

    vec3 worldPos = vec3(
      (screenUv.x - 0.5) * uWorldSize.x,
      (screenUv.y - 0.5) * uWorldSize.y,
      0.0
    );
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const BACKDROP_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vArtworkUv;
  varying vec2 vScreenUv;

  uniform sampler2D uArtwork;
  uniform float uTime;
  uniform float uSafeReadZoneX;
  uniform float uIsDark;

  // Dynamic light spill around focal anchor (e.g. Gemini's floating star)
  uniform vec4 uSpillPosRad;   // screenUvX, screenUvY (bottom-left), radiusUv, haloRadiusUv
  uniform vec4 uSpillColor;    // r, g, b, strength
  uniform float uRipple;       // 0..1 expanding mood wave
  uniform float uAspect;       // viewportWidth / viewportHeight

  // Optional Milky Way / sky nebula shimmer band
  uniform vec4 uNebulaLine;    // startUvX, startUvY, endUvX, endUvY (bottom-left)
  uniform vec2 uNebulaParams;  // widthUv, strength
  uniform vec3 uNebulaColorA;
  uniform vec3 uNebulaColorB;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec2 texUv = clamp(vArtworkUv, vec2(0.0005), vec2(0.9995));
    vec3 color = texture2D(uArtwork, texUv).rgb;

    // Preserve chat legibility in the left-center reading area.
    float rightZone = smoothstep(uSafeReadZoneX - 0.12, uSafeReadZoneX + 0.06, vScreenUv.x);

    // 1. Optional gentle Milky Way shimmer band (dark starry skies)
    if (uNebulaParams.y > 0.001) {
      vec2 a = uNebulaLine.xy;
      vec2 b = uNebulaLine.zw;
      vec2 ab = b - a;
      float abLen2 = max(0.0001, dot(ab, ab));
      float proj = clamp(dot(vScreenUv - a, ab) / abLen2, 0.0, 1.0);
      vec2 closest = a + ab * proj;
      vec2 diff = (vScreenUv - closest) * vec2(uAspect, 1.0);
      float dist = length(diff) / max(0.01, uNebulaParams.x);
      float bandMask = exp(-dist * dist * 1.45) * smoothstep(0.0, 0.2, proj) * (1.0 - smoothstep(0.82, 1.0, proj));
      float flow1 = noise(vScreenUv * vec2(7.0, 5.5) + vec2(uTime * 0.06, -uTime * 0.035));
      float flow2 = noise(vScreenUv * vec2(13.0, 11.0) - vec2(uTime * 0.045, uTime * 0.05));
      float shimmer = (0.55 * flow1 + 0.45 * flow2) * bandMask * uNebulaParams.y;
      vec3 nebColor = mix(uNebulaColorA, uNebulaColorB, flow2);
      color = clamp(color + nebColor * shimmer * (1.0 - color * 0.55), 0.0, 1.0);
    }

    // 2. Dynamic light spill around character focal point / prism
    if (uSpillColor.a > 0.001 && rightZone > 0.001) {
      vec2 dVec = (vScreenUv - uSpillPosRad.xy) * vec2(uAspect, 1.0);
      float d = length(dVec);
      float rCore = max(0.01, uSpillPosRad.z);
      float rHalo = max(0.02, uSpillPosRad.w);
      float breathe = 0.84 + 0.16 * sin(uTime * 1.75);
      float coreGlow = exp(-pow(d / rCore, 2.0) * 1.65);
      float haloGlow = exp(-pow(d / rHalo, 2.0) * 1.35) * 0.38;
      float glow = (coreGlow + haloGlow) * uSpillColor.a * breathe;

      // Expanding iridescent mood ripple ring on task start/complete/review/greet
      if (uRipple > 0.001 && uRipple < 0.999) {
        float rippleR = mix(rCore * 0.4, rHalo * 1.6, uRipple);
        float band = (d - rippleR) / max(0.008, rCore * 0.22);
        glow += exp(-band * band) * sin(uRipple * 3.14159265) * max(0.35, uSpillColor.a) * 0.95;
      }

      float amount = clamp(glow * rightZone, 0.0, 0.68);
      if (uIsDark > 0.5) {
        color = clamp(color + uSpillColor.rgb * amount * (1.0 - color * 0.5), 0.0, 1.0);
      } else {
        float luma = dot(color, vec3(0.299, 0.587, 0.114));
        vec3 lifted = clamp(color + uSpillColor.rgb * amount * 0.5 * (1.0 - color * 0.5), 0.0, 1.0);
        vec3 tinted = mix(color, mix(color, uSpillColor.rgb, 0.44), amount * 0.48);
        color = mix(lifted, tinted, smoothstep(0.65, 0.96, luma));
      }
    }

    gl_FragColor = vec4(color, 1.0);
  }
`;

function rootOf(rig: CharacterWallpaperRig, [x, y, rx, ry]: Region): [number, number] {
  const dx = rig.head[0] - x;
  const dy = rig.head[1] - y;
  const distance = Math.hypot(dx / rx, dy / ry) || 1;
  return [x + dx / distance, y + dy / distance];
}

function buildRiggedBackdropGeometry(
  THREE: ThreeNamespace,
  artworkWidth: number,
  artworkHeight: number,
  rig?: CharacterWallpaperRig,
): THREE.BufferGeometry {
  if (!rig) {
    // Simple 2-triangle quad covering full artwork bounds
    const geometry = new THREE.BufferGeometry();
    const pos = new Float32Array([
      0, 0, 0,
      artworkWidth, 0, 0,
      0, artworkHeight, 0,
      artworkWidth, artworkHeight, 0,
    ]);
    const art = new Float32Array([
      0, 0,
      artworkWidth, 0,
      0, artworkHeight,
      artworkWidth, artworkHeight,
    ]);
    const weights = new Float32Array(16);
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("aArtworkPos", new THREE.BufferAttribute(art, 2));
    geometry.setAttribute("aWeights", new THREE.BufferAttribute(weights, 4));
    geometry.setIndex([0, 2, 1, 1, 2, 3]);
    return geometry;
  }

  const { vertices, indices } = createCharacterMesh(artworkWidth, artworkHeight, rig);
  const vertexCount = vertices.length / 6;
  const dummyPositions = new Float32Array(vertexCount * 3);
  const artworkPositions = new Float32Array(vertexCount * 2);
  const weights = new Float32Array(vertexCount * 4);

  for (let i = 0; i < vertexCount; i++) {
    const src = i * 6;
    const x = vertices[src];
    const y = vertices[src + 1];
    artworkPositions[i * 2] = x;
    artworkPositions[i * 2 + 1] = y;
    weights[i * 4] = vertices[src + 2];
    weights[i * 4 + 1] = vertices[src + 3];
    weights[i * 4 + 2] = vertices[src + 4];
    weights[i * 4 + 3] = vertices[src + 5];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(dummyPositions, 3));
  geometry.setAttribute("aArtworkPos", new THREE.BufferAttribute(artworkPositions, 2));
  geometry.setAttribute("aWeights", new THREE.BufferAttribute(weights, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

export function createBackdropPlaneEffect(): ThreeWallpaperEffectPlugin {
  let mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;
  let presetRef: ThreeWallpaperMountContext["preset"] | null = null;
  let rigRef: CharacterWallpaperRig | undefined;
  let rhythmOffset = 0;
  let chestLiftRange = 3.5;

  function syncProjection(projection: CoverProjection) {
    if (!mesh || !presetRef) return;
    const uniforms = mesh.material.uniforms;
    uniforms.uImageSize.value.set(projection.artworkWidth, projection.artworkHeight);
    uniforms.uCropOrigin.value.set(projection.cropLeft, projection.cropTop);
    uniforms.uVisibleSize.value.set(projection.visibleWidth, projection.visibleHeight);
    uniforms.uWorldSize.value.set(projection.worldWidth, projection.worldHeight);
    uniforms.uSafeReadZoneX.value = projection.safeReadZoneX;
    uniforms.uAspect.value = projection.viewportWidth / projection.viewportHeight;

    // Keep computeArtworkUvCrop referenced for exact cover consistency check
    void computeArtworkUvCrop(projection);

    if (presetRef.lightSpill) {
      const [u, v] = artworkToViewportUv(
        projection,
        presetRef.lightSpill.anchor[0],
        presetRef.lightSpill.anchor[1],
      );
      const rCore = artworkRadiusToWorld(projection, presetRef.lightSpill.radiusPx, 0) / projection.worldHeight;
      const rHalo = artworkRadiusToWorld(projection, presetRef.lightSpill.haloRadiusPx, 0) / projection.worldHeight;
      uniforms.uSpillPosRad.value.set(u, 1 - v, rCore, rHalo);
    } else {
      uniforms.uSpillPosRad.value.set(0.75, 0.5, 0.1, 0.25);
    }

    if (presetRef.nebulaBand) {
      const [su, sv] = artworkToViewportUv(projection, presetRef.nebulaBand.start[0], presetRef.nebulaBand.start[1]);
      const [eu, ev] = artworkToViewportUv(projection, presetRef.nebulaBand.end[0], presetRef.nebulaBand.end[1]);
      const wUv = artworkRadiusToWorld(projection, presetRef.nebulaBand.widthPx, 0) / projection.worldHeight;
      uniforms.uNebulaLine.value.set(su, 1 - sv, eu, 1 - ev);
      uniforms.uNebulaParams.value.set(wUv, presetRef.nebulaBand.strength);
    } else {
      uniforms.uNebulaParams.value.set(0.1, 0);
    }
  }

  return {
    id: "backdrop-plane",
    mount(ctx) {
      sceneRef = ctx.scene;
      presetRef = ctx.preset;
      rigRef = ctx.characterRig;
      rhythmOffset = rigRef ? (rigRef.head[0] % 13) * 0.058 : 0;
      chestLiftRange = rigRef ? Math.min(5.2, rigRef.chest[3] * 0.085) : 0;

      const pivot = rigRef
        ? (rigRef.headContact ?? [rigRef.head[0], rigRef.head[1] + rigRef.head[3] * 0.72])
        : [0, 0];
      const rootA = rigRef ? rootOf(rigRef, rigRef.sway[0]) : [0, 0];
      const rootB = rigRef ? rootOf(rigRef, rigRef.sway[1]) : [0, 0];
      const neb = ctx.preset.nebulaBand;

      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: BACKDROP_VERTEX,
        fragmentShader: BACKDROP_FRAGMENT,
        side: ctx.THREE.DoubleSide,
        depthWrite: false,
        depthTest: false,
        uniforms: {
          uArtwork: { value: ctx.artworkTexture },
          uImageSize: { value: new ctx.THREE.Vector2(ctx.projection.artworkWidth, ctx.projection.artworkHeight) },
          uCropOrigin: { value: new ctx.THREE.Vector2(0, 0) },
          uVisibleSize: { value: new ctx.THREE.Vector2(ctx.projection.artworkWidth, ctx.projection.artworkHeight) },
          uWorldSize: { value: new ctx.THREE.Vector2(ctx.projection.worldWidth, ctx.projection.worldHeight) },
          uParallaxUv: { value: new ctx.THREE.Vector2(0, 0) },
          uZoom: { value: 1.0 },
          uMotionAmount: { value: 0.0 },
          uHeadPivot: { value: new ctx.THREE.Vector2(pivot[0], pivot[1]) },
          uTurn: { value: new ctx.THREE.Vector2(1, 0) },
          uLift: { value: new ctx.THREE.Vector2(0, 0) },
          uLean: { value: new ctx.THREE.Vector2(0, 0) },
          uSway: { value: new ctx.THREE.Vector2(0, 0) },
          uRoots: { value: new ctx.THREE.Vector4(rootA[0], rootA[1], rootB[0], rootB[1]) },
          uTime: { value: 0 },
          uSafeReadZoneX: { value: ctx.projection.safeReadZoneX },
          uIsDark: { value: ctx.preset.isDark ? 1.0 : 0.0 },
          uSpillPosRad: { value: new ctx.THREE.Vector4(0.75, 0.5, 0.1, 0.25) },
          uSpillColor: { value: new ctx.THREE.Vector4(0, 0, 0, 0) },
          uRipple: { value: 0 },
          uAspect: { value: ctx.projection.viewportWidth / ctx.projection.viewportHeight },
          uNebulaLine: { value: new ctx.THREE.Vector4(0, 0, 1, 1) },
          uNebulaParams: { value: new ctx.THREE.Vector2(0.1, 0) },
          uNebulaColorA: {
            value: new ctx.THREE.Vector3(
              neb?.colorA[0] ?? 0.52,
              neb?.colorA[1] ?? 0.42,
              neb?.colorA[2] ?? 0.92,
            ),
          },
          uNebulaColorB: {
            value: new ctx.THREE.Vector3(
              neb?.colorB[0] ?? 0.72,
              neb?.colorB[1] ?? 0.56,
              neb?.colorB[2] ?? 0.98,
            ),
          },
        },
      });

      const geometry = buildRiggedBackdropGeometry(
        ctx.THREE,
        ctx.projection.artworkWidth,
        ctx.projection.artworkHeight,
        ctx.preset.characterMotion ? rigRef : undefined,
      );
      mesh = new ctx.THREE.Mesh(geometry, material);
      mesh.position.set(0, 0, 0);
      mesh.renderOrder = -10;
      mesh.frustumCulled = false;
      ctx.scene.add(mesh);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!mesh || !presetRef) return;
      const uniforms = mesh.material.uniforms;
      uniforms.uTime.value = frame.elapsed;

      // Subtle undistorted camera parallax on pointer movement; 0 at rest so crop matches CSS 1:1.
      const parallaxMag = presetRef.parallaxStrength * frame.pointerActive;
      const maxShift = 0.0065 * parallaxMag;
      uniforms.uParallaxUv.value.set(
        -frame.pointerX * maxShift,
        frame.pointerY * maxShift * 0.75,
      );
      uniforms.uZoom.value = 1.0 + maxShift * 2.4;

      // Natural character breathing, rigid head tilt & hair/tail breeze (zero fake eye-blinking!)
      const motionCfg = presetRef.characterMotion;
      if (motionCfg && rigRef && frame.elapsed > 0.0001) {
        const intro = Math.min(1, frame.elapsed / 0.85);
        const smoothIntro = intro * intro * (3 - 2 * intro);
        const speedBoost = 1.0 + frame.mood.energy * 0.22;
        const breathPhase = frame.elapsed * (TAU / (4.4 + rhythmOffset)) * speedBoost;
        const headPhase = frame.elapsed * (TAU / (8.4 + rhythmOffset));
        const breezePhase = frame.elapsed * (TAU / (3.9 + rhythmOffset));

        // Smooth asymmetric breathing wave (0..1)
        const breath = (1 - Math.cos(breathPhase + 0.22 * (1 - Math.cos(breathPhase)))) * 0.5;
        const greetLift = frame.mood.greetSpin > 0 ? Math.sin(frame.mood.greetSpin * Math.PI) : 0;

        const breathScale = motionCfg.breathIntensity;
        const headScale = motionCfg.headSwayIntensity;
        const hairScale = motionCfg.hairSwayIntensity;

        const chestLift = chestLiftRange * breath * (rigRef.chestBreathScale ?? 1) * breathScale;
        const headLift = rigRef.headContact
          ? 0
          : (chestLiftRange * breath * 0.92 + greetLift * 3.0 - frame.pointerY * frame.pointerActive * 1.4) * breathScale;
        const headLean = rigRef.headContact
          ? 0
          : (frame.pointerX * frame.pointerActive * 2.4 - frame.mood.typingTilt * 2.2) * headScale;

        const maxHeadAngle = rigRef.headContact ? 0.015 : 0.028;
        const headAngle = (
          maxHeadAngle * Math.sin(headPhase)
          + 0.018 * frame.pointerX * frame.pointerActive
          - 0.014 * frame.mood.typingTilt
          + 0.022 * greetLift
        ) * headScale;

        const swayA = (
          0.036 * Math.sin(breezePhase - 0.22)
          + 0.018 * Math.sin(headPhase - 0.35)
          + 0.014 * frame.mood.energy * Math.sin(frame.elapsed * 2.6)
        ) * hairScale;
        const swayB = (
          0.042 * Math.sin(breezePhase * 0.88 - 0.58)
          + 0.016 * Math.sin(headPhase - 0.62)
          + 0.014 * frame.mood.energy * Math.cos(frame.elapsed * 2.3)
        ) * hairScale;

        uniforms.uMotionAmount.value = smoothIntro;
        uniforms.uTurn.value.set(Math.cos(headAngle), Math.sin(headAngle));
        uniforms.uLift.value.set(headLift, chestLift);
        uniforms.uLean.value.set(headLean, greetLift * 1.1);
        uniforms.uSway.value.set(swayA, swayB);
      } else {
        uniforms.uMotionAmount.value = 0;
        uniforms.uTurn.value.set(1, 0);
        uniforms.uLift.value.set(0, 0);
        uniforms.uLean.value.set(0, 0);
        uniforms.uSway.value.set(0, 0);
      }

      if (presetRef.lightSpill) {
        const base = presetRef.lightSpill.baseStrength;
        const moodBoost = frame.mood.energy * (presetRef.isDark ? 0.34 : 0.22);
        const strength = frame.elapsed <= 0.0001 ? 0 : Math.min(0.62, base + moodBoost);
        uniforms.uSpillColor.value.set(
          frame.mood.accentR,
          frame.mood.accentG,
          frame.mood.accentB,
          strength,
        );
        uniforms.uRipple.value = frame.mood.ripple;
      } else {
        uniforms.uSpillColor.value.w = 0;
        uniforms.uRipple.value = 0;
      }

      if (presetRef.nebulaBand) {
        const baseNeb = presetRef.nebulaBand.strength;
        uniforms.uNebulaParams.value.y = frame.elapsed <= 0.0001
          ? 0
          : baseNeb * (0.85 + 0.65 * frame.mood.energy);
      }
    },
    dispose() {
      if (mesh) {
        sceneRef?.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh = null;
      }
      sceneRef = null;
      presetRef = null;
      rigRef = undefined;
    },
  };
}
