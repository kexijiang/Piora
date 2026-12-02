import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createJiti } from "jiti";

const { guardCompanionWindow, sanitizeCompanionHitRegion } = await createJiti(import.meta.url).import("../desktop/src/companion-window-guard.ts");
const size = { width: 156, height: 184 };
function fixture(t) {
  let time = 1000;
  let bounds = { x: 100, y: 100, ...size };
  let area = { x: 0, y: 0, width: 1920, height: 1040 };
  let cursor = { x: 120, y: 120 };
  const calls = [];
  const writes = [], errors = [];
  let dragExpired = 0;
  const nativeRect = next => {
    for (const value of Object.values(next)) assert.ok(Number.isInteger(value) && value >= -2147483648 && value <= 2147483647, "native argument must be int32");
    writes.push(next);
  };
  const window = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), isDestroyed: () => false, isVisible: () => true,
    getBounds: () => ({ ...bounds }), setBounds: (next) => { nativeRect(next); bounds = next; },
    setPosition: (x, y) => { nativeRect({ x, y }); bounds = { ...bounds, x, y }; },
    setIgnoreMouseEvents: (...args) => calls.push(args),
  });
  const guard = guardCompanionWindow(window, {
    getDisplayNearestPoint: point => { for (const value of Object.values(point)) assert.ok(Number.isInteger(value)); return { workArea: area }; }, getCursorScreenPoint: () => cursor,
  }, size, () => time, error => errors.push(error), () => { dragExpired += 1; });
  t.after(() => window.emit("closed"));
  return { guard, window, calls, writes, errors, dragExpired: () => dragExpired, bounds: () => bounds, move: (point) => { cursor = point; },
    advance: (ms) => { time += ms; }, nativeBounds: (next) => { bounds = next; }, display: (next) => { area = next; } };
}

test("hit testing uses bounded local coordinates and fails open after missing heartbeats", (t) => {
  const f = fixture(t);
  f.guard.updateHitRegion({ x: 10, y: 10, width: 40, height: 40 });
  assert.deepEqual(f.calls.at(-1), [false]);
  for (let n = 0; n < 1000; n++) f.guard.sync();
  assert.equal(f.calls.length, 2, "stable hit regions must not reinstall native hooks");
  f.move({ x: 190, y: 190 }); f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [true]);
  f.guard.setDragging(true);
  assert.deepEqual(f.calls.at(-1), [false]);
  f.advance(1600); f.guard.updateHitRegion({ x: 10, y: 10, width: 40, height: 40 });
  assert.deepEqual(f.calls.at(-1), [true], "lost drag-end cannot retain whole-window input");
  f.move({ x: 120, y: 120 }); f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [false]);
  f.advance(1600); f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [true]);
  f.guard.updateHitRegion({ x: 10, y: 10, width: 40, height: 40 });
  f.window.webContents.emit("render-process-gone");
  assert.deepEqual(f.calls.at(-1), [true]);
});

test("invalid motion points and display geometry skip native writes and recover on the next valid frame", t => {
  const f = fixture(t);
  const original = f.bounds();
  for (const value of [NaN, Infinity, -Infinity, 2147483648, -2147483649]) {
    for (const key of ["x", "y"]) {
      assert.equal(f.guard.place({ x: 50, y: 50, [key]: value }), undefined);
      f.display({ x: 0, y: 0, width: 1920, height: 1080, [key]: value });
      assert.doesNotThrow(() => f.guard.sync());
    }
  }
  for (const key of ["width", "height"]) for (const value of [NaN, Infinity, 0, -1, 2147483648]) {
    f.display({ x: 0, y: 0, width: 1920, height: 1080, [key]: value });
    assert.equal(f.guard.place({ x: 50, y: 50 }), undefined);
  }
  assert.deepEqual(f.bounds(), original);
  assert.equal(f.writes.length, 0);
  assert.equal(f.errors.length, 1, "invalid-display diagnostics are rate limited");
  f.display({ x: -1920, y: -100, width: 1920, height: 1080 });
  assert.deepEqual(f.guard.place({ x: -200.3, y: 100.6 }), { x: -200, y: 101, ...size });
  assert.equal(f.writes.length, 1);
});

test("native window failures never escape placement or the periodic sync callback", t => {
  const f = fixture(t);
  const failure = new Error("native window disappeared");
  f.window.setPosition = () => { throw failure; };
  assert.doesNotThrow(() => f.guard.place({ x: 200, y: 200 }));
  assert.equal(f.errors[0], failure);
  f.advance(5000);
  f.window.getBounds = () => { throw failure; };
  assert.doesNotThrow(() => f.guard.sync());
  assert.equal(f.errors.length, 2);
  f.window.setIgnoreMouseEvents = () => { throw failure; };
  assert.doesNotThrow(() => f.window.emit("hide"));
});

test("repeated size drift and removed or negative-coordinate monitors keep the fixed pet visible", (t) => {
  const f = fixture(t);
  for (let n = 0; n < 2000; n++) {
    const area = n % 2 ? { x: -1280, y: -200, width: 1280, height: 984 } : { x: 0, y: 0, width: 1920, height: 1040 };
    f.display(area);
    f.nativeBounds({ x: 5000, y: -5000, width: 3840, height: 2160 });
    f.guard.sync();
    const b = f.bounds();
    assert.equal(b.width, size.width); assert.equal(b.height, size.height);
    assert.ok(b.x >= area.x && b.x + b.width <= area.x + area.width);
    assert.ok(b.y >= area.y && b.y + b.height <= area.y + area.height);
  }
  f.guard.place({ x: -99999, y: 99999 });
  assert.deepEqual(f.bounds(), { x: -1280, y: 600, ...size });
});

test("malformed and oversized renderer rectangles never enlarge the native input window", () => {
  for (const input of [null, true, {}, { x: NaN, y: 0, width: 50, height: 50 }, { x: 200, y: 0, width: 10, height: 10 }]) {
    assert.equal(sanitizeCompanionHitRegion(input, size), null);
  }
  assert.deepEqual(sanitizeCompanionHitRegion({ x: -1000, y: -1000, width: 10000, height: 10000 }, size), { x: 0, y: 0, ...size });
});

test("resizing updates native bounds and hit geometry without DPI ratcheting", t => {
  const f = fixture(t);
  f.guard.setSize({ width: 312, height: 368 }, { x: 1800, y: 900 });
  assert.deepEqual(f.bounds(), { x: 1608, y: 672, width: 312, height: 368 });
  f.move({ x: 1900, y: 1000 });
  f.guard.updateHitRegion({ x: 280, y: 300, width: 30, height: 40 });
  assert.deepEqual(f.calls.at(-1), [false]);
  for (let n = 0; n < 10; n++) f.guard.sync();
  assert.equal(f.bounds().width, 312);
  f.guard.setSize({ width: 156, height: 184 });
  assert.equal(f.bounds().width, 156);
  assert.deepEqual(f.calls.at(-1), [true]);
});
test("active resize capture stays interactive outside bounds and expires", t => {
  const f = fixture(t);
  f.guard.setDragging(true);
  f.move({ x: 1000, y: 1000 }); f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [false]);
  f.advance(1600); f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [true]);
  assert.equal(f.dragExpired(), 1);
  // Subsequent syncs do not repeat expiration once the drag lease has cleared.
  f.guard.sync();
  assert.equal(f.dragExpired(), 1);
});

test("active drag keeps pointer capture across transient bounds failures, stale hit regions, and resize updates", t => {
  const f = fixture(t);
  f.guard.updateHitRegion({ x: 10, y: 10, width: 40, height: 40 });
  f.guard.setDragging(true);
  assert.deepEqual(f.calls.at(-1), [false]);

  // Simulate stale hit region + transient invalid display metrics during drag.
  f.advance(1200);
  f.guard.setDragging(true);
  f.advance(600); // hit region is now >1500ms stale, drag lease is still fresh
  f.display({ x: 0, y: 0, width: NaN, height: 1040 });
  f.move({ x: 1500, y: 900 });
  f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [false], "stale hit region or invalid display cannot flip to click-through mid-drag");
  assert.equal(f.dragExpired(), 0);

  // Restore valid display and simulate a single transient native write failure in placeDrag.
  f.display({ x: 0, y: 0, width: 1920, height: 1040 });
  let attempts = 0;
  const originalSetPosition = f.window.setPosition;
  f.window.setPosition = (x, y) => {
    attempts += 1;
    if (attempts === 1) throw new Error("transient native glitch");
    return originalSetPosition(x, y);
  };
  const placed = f.guard.placeDrag({ x: 320, y: 240 });
  assert.deepEqual(placed, { x: 320, y: 240, ...size });
  assert.equal(attempts, 2, "placeDrag retries once on transient native failure");
  assert.deepEqual(f.calls.at(-1), [false]);

  // Resizing during an active drag must not flash setIgnoreMouseEvents(true).
  const callsBeforeResize = f.calls.length;
  f.guard.setSize({ width: 200, height: 236 }, { x: 320, y: 240 });
  assert.equal(f.calls.length, callsBeforeResize, "setSize preserves active drag without toggling click-through");
  assert.deepEqual(f.calls.at(-1), [false]);

  // Once heartbeats stop past the lease, drag expires and fails open.
  f.advance(1600);
  f.guard.sync();
  assert.deepEqual(f.calls.at(-1), [true]);
  assert.equal(f.dragExpired(), 1);
});
