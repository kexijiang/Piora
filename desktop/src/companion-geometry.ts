import type { Point, Rectangle } from "electron";

function nativeInteger(value: number): number {
  // Electron's Point/Rectangle bindings require signed 32-bit integers.
  // Reject invalid input instead of coercing it to a distant screen edge.
  if (!Number.isFinite(value) || value < -2147483648 || value > 2147483647) {
    throw new RangeError("Invalid companion window geometry: expected a finite int32 coordinate");
  }
  return Math.round(value);
}

export function checkedCompanionPoint(point: Point): Point {
  return { x: nativeInteger(point.x), y: nativeInteger(point.y) };
}

export function checkedCompanionBounds(bounds: Rectangle): Rectangle {
  const point = checkedCompanionPoint(bounds);
  const width = nativeInteger(bounds.width);
  const height = nativeInteger(bounds.height);
  if (width <= 0 || height <= 0) throw new RangeError("Invalid companion window geometry: expected positive dimensions");
  nativeInteger(point.x + width);
  nativeInteger(point.y + height);
  return { ...point, width, height };
}
