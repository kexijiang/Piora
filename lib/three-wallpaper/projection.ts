import type { AnchorPx, CoverProjection } from "./types";

export const DEFAULT_STAGE_FOV_DEG = 38;
export const DEFAULT_STAGE_CAMERA_Z = 10;
export const DEFAULT_SAFE_READ_ZONE_X = 0.56;

const DEG_TO_RAD = Math.PI / 180;

/**
 * Computes CSS `background-size: cover` + `background-position: (focusX, focusY)`
 * mapping into a Three.js PerspectiveCamera frustum at z = 0.
 *
 * Guarantees sub-pixel parity with `body::before` static artwork across any
 * aspect ratio, split-screen width, or settings dialog resize.
 */
export function computeCoverProjection(params: {
  artworkWidth: number;
  artworkHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  focusX?: number;
  focusY?: number;
  fovDeg?: number;
  cameraZ?: number;
  safeReadZoneX?: number;
}): CoverProjection {
  const artworkWidth = Math.max(1, params.artworkWidth);
  const artworkHeight = Math.max(1, params.artworkHeight);
  const viewportWidth = Math.max(1, params.viewportWidth);
  const viewportHeight = Math.max(1, params.viewportHeight);
  const focusX = clamp01(params.focusX ?? 0.8);
  const focusY = clamp01(params.focusY ?? 0.5);
  const fovDeg = params.fovDeg ?? DEFAULT_STAGE_FOV_DEG;
  const cameraZ = params.cameraZ ?? DEFAULT_STAGE_CAMERA_Z;
  const safeReadZoneX = clamp01(params.safeReadZoneX ?? DEFAULT_SAFE_READ_ZONE_X);

  const coverScale = Math.max(viewportWidth / artworkWidth, viewportHeight / artworkHeight);
  const visibleWidth = viewportWidth / coverScale;
  const visibleHeight = viewportHeight / coverScale;
  const cropLeft = (artworkWidth - visibleWidth) * focusX;
  const cropTop = (artworkHeight - visibleHeight) * focusY;

  const worldHeight = 2 * cameraZ * Math.tan((fovDeg * 0.5) * DEG_TO_RAD);
  const worldWidth = worldHeight * (viewportWidth / viewportHeight);

  return {
    artworkWidth,
    artworkHeight,
    viewportWidth,
    viewportHeight,
    focusX,
    focusY,
    coverScale,
    visibleWidth,
    visibleHeight,
    cropLeft,
    cropTop,
    fovDeg,
    cameraZ,
    worldWidth,
    worldHeight,
    safeReadZoneX,
  };
}

/** Maps an original artwork pixel [px, py] (top-left origin) to viewport UV [0..1, 0..1]. */
export function artworkToViewportUv(
  projection: CoverProjection,
  px: number,
  py: number,
): readonly [u: number, v: number] {
  return [
    (px - projection.cropLeft) / projection.visibleWidth,
    (py - projection.cropTop) / projection.visibleHeight,
  ];
}

/**
 * Maps an artwork pixel [px, py] onto a world plane at depth `z` so that it
 * projects to the exact same screen pixel under the perspective camera.
 */
export function artworkToWorld(
  projection: CoverProjection,
  px: number,
  py: number,
  z = 0,
): readonly [x: number, y: number, z: number] {
  const [u, v] = artworkToViewportUv(projection, px, py);
  const depthScale = (projection.cameraZ - z) / projection.cameraZ;
  return [
    (u - 0.5) * projection.worldWidth * depthScale,
    (0.5 - v) * projection.worldHeight * depthScale,
    z,
  ];
}

/** Converts an artwork pixel radius into world units at depth `z`. */
export function artworkRadiusToWorld(
  projection: CoverProjection,
  radiusPx: number,
  z = 0,
): number {
  const depthScale = (projection.cameraZ - z) / projection.cameraZ;
  return (radiusPx / projection.visibleHeight) * projection.worldHeight * depthScale;
}

/**
 * Computes WebGL UV offset/scale (bottom-left texture origin) for a full-viewport
 * quad sampling the original artwork with exact CSS cover crop parity.
 */
export function computeArtworkUvCrop(projection: CoverProjection): {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scaleX: number;
  readonly scaleY: number;
} {
  const scaleX = projection.visibleWidth / projection.artworkWidth;
  const scaleY = projection.visibleHeight / projection.artworkHeight;
  const offsetX = projection.cropLeft / projection.artworkWidth;
  // Flip Y because Three.js Texture has flipY=true (v=0 is image bottom, v=1 is image top).
  const offsetY = 1 - (projection.cropTop + projection.visibleHeight) / projection.artworkHeight;
  return { offsetX, offsetY, scaleX, scaleY };
}

/** Maps a pointer client position into artwork pixel coordinates. */
export function viewportToArtworkPx(
  projection: CoverProjection,
  viewportX: number,
  viewportY: number,
): AnchorPx {
  const u = viewportX / projection.viewportWidth;
  const v = viewportY / projection.viewportHeight;
  return [
    projection.cropLeft + u * projection.visibleWidth,
    projection.cropTop + v * projection.visibleHeight,
  ];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
