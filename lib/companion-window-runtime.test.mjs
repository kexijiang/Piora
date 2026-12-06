import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url);
const geometry = await jiti.import("../desktop/src/companion-geometry.ts");
const motion = await jiti.import("../desktop/src/companion-motion.ts");
const main = await readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
const source = main.slice(main.indexOf("let companionWindowErrorAt"), main.indexOf("function getCompanionWindowPosition("));
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function fixture() {
  let now = 1000;
  let area = { x: -1000, y: -200, width: 2000, height: 1000 };
  const bounds = { x: 100, y: 200, width: 156, height: 184 };
  const writes = [], events = [], errors = [], timers = new Set();
  const context = {
    ...geometry, ...motion,
    COMPANION_BUBBLE_WIDTH: 300, COMPANION_BUBBLE_HEIGHT: 128,
    COMPANION_MOTION_STATE_CHANNEL: "motion",
    companionMotionRevision: 0, companionMotionTimer: undefined, companionDragState: undefined,
    Date: { now: () => now }, logger: { warn: (...args) => errors.push(args) },
    setInterval: callback => { const timer = { callback, unref() {} }; timers.add(timer); return timer; },
    clearInterval: timer => timers.delete(timer),
    companionWindow: {
      isDestroyed: () => false, getBounds: () => ({ ...bounds }),
      webContents: { send: (...args) => events.push(args) },
    },
    companionBubbleWindow: {
      isDestroyed: () => false,
      setBounds: next => { assert.deepEqual({ ...geometry.checkedCompanionBounds(next) }, { ...next }); writes.push(next); },
    },
    companionWindowGuard: { place: point => ({ ...bounds, ...point }), setDragging() {} },
    screen: {
      getDisplayNearestPoint: point => {
        assert.deepEqual({ ...geometry.checkedCompanionPoint(point) }, { ...point });
        return { workArea: area };
      },
      getCursorScreenPoint: () => ({ x: 120, y: 220 }),
    },
  };
  runInNewContext(compiled, context);
  return {
    context, writes, events, errors, timers,
    tick: (ms = 16) => { now += ms; for (const timer of [...timers]) timer.callback(); },
    display: next => { area = next; },
  };
}

test("motion stops without forwarding rejected geometry to the bubble, then can restart", () => {
  const f = fixture(), c = f.context;
  const input = { distance: 120, durationMs: 1000 };
  assert.equal(c.startCompanionWindowMotion(input).ok, true);
  f.tick();
  assert.equal(f.writes.length, 1);
  c.companionWindowGuard.place = () => undefined;
  assert.doesNotThrow(() => f.tick());
  assert.equal(f.timers.size, 0);
  assert.equal(f.writes.length, 1, "a rejected pet frame must not move the bubble alone");
  assert.equal(f.events.at(-1)[1].moving, false);
  c.companionWindowGuard.place = point => ({ ...point, width: 156, height: 184 });
  assert.equal(c.startCompanionWindowMotion(input).ok, true);
  f.tick(1000);
  assert.equal(f.timers.size, 0);
  assert.ok(f.writes.length > 1);
});

test("timer exceptions clear motion even when the renderer cannot receive the stopped event", () => {
  const f = fixture(), c = f.context;
  assert.equal(c.startCompanionWindowMotion({ distance: 120, durationMs: 1000 }).ok, true);
  c.companionWindowGuard.place = () => { throw new Error("native window unavailable"); };
  c.companionWindow.webContents.send = () => { throw new Error("renderer gone"); };
  assert.doesNotThrow(() => f.tick());
  assert.equal(f.timers.size, 0);
  assert.equal(c.companionMotionTimer, undefined);
  assert.equal(f.writes.length, 0);
  assert.equal(f.errors.length, 1);
});

test("invalid display geometry cannot start motion or move bubbles and diagnostics are rate limited", () => {
  const f = fixture(), c = f.context;
  for (const value of [NaN, Infinity, -Infinity, 2147483648, -2147483649]) {
    for (const key of ["x", "y", "width", "height"]) {
      f.display({ x: 0, y: 0, width: 1920, height: 1080, [key]: value });
      assert.equal(c.startCompanionWindowMotion({ distance: 120, durationMs: 1000 }).ok, false);
      assert.doesNotThrow(() => c.positionCompanionBubble());
    }
  }
  assert.equal(f.timers.size, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.errors.length, 1);
  f.tick(5000);
  c.positionCompanionBubble();
  assert.equal(f.errors.length, 2);
  f.display({ x: -1280, y: -200, width: 1280, height: 984 });
  c.positionCompanionBubble({ x: -300.4, y: 120.6, width: 156, height: 184 });
  assert.deepEqual({ ...f.writes.at(-1) }, { x: -372, y: 9, width: 300, height: 128 });
});

test("bubble failures and invalid pet geometry remain contained", () => {
  const f = fixture(), c = f.context;
  for (const value of [NaN, Infinity, 2147483648]) {
    for (const key of ["x", "y", "width", "height"]) {
      assert.doesNotThrow(() => c.positionCompanionBubble({ x: 100, y: 200, width: 156, height: 184, [key]: value }));
    }
  }
  assert.equal(f.writes.length, 0);
  c.companionBubbleWindow.setBounds = () => { throw new Error("bubble closed during update"); };
  assert.doesNotThrow(() => c.positionCompanionBubble());
  c.companionWindow.getBounds = () => { throw new Error("pet closed during update"); };
  assert.doesNotThrow(() => c.positionCompanionBubble());
  assert.equal(f.errors.length, 1);
});

test("dragging skips bad cursor/display data and only follows successfully placed pet frames", () => {
  const f = fixture(), c = f.context;
  assert.equal(c.startCompanionWindowDrag(), true);
  c.companionWindowGuard.place = () => undefined;
  assert.equal(c.updateCompanionWindowDrag(), false);
  assert.equal(f.writes.length, 0);
  c.screen.getCursorScreenPoint = () => ({ x: 100, y: NaN });
  assert.equal(c.updateCompanionWindowDrag(), false);
  assert.equal(c.startCompanionWindowDrag(), false);
  assert.equal(c.companionDragState, undefined);
  assert.equal(f.writes.length, 0);
  c.screen.getCursorScreenPoint = () => ({ x: 120, y: 220 });
  c.companionWindowGuard.place = point => point;
  assert.equal(c.startCompanionWindowDrag(), true);
  f.display({ x: 0, y: NaN, width: 1920, height: 1080 });
  assert.equal(c.updateCompanionWindowDrag(), false);
  assert.equal(f.writes.length, 0);
  f.display({ x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(c.updateCompanionWindowDrag(), true);
  assert.equal(f.writes.length, 1);
});
