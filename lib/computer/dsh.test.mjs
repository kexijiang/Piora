import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { DshDesktopBackend } = await jiti.import("./dsh.ts");
const { DshSession, dshElicit, dshLaunch } = await jiti.import("./dsh-session.ts");
const { dshProgram } = await jiti.import("./dsh-program.ts");

test("DSH launches only the isolated official profile, independent of inherited consent", () => {
  const path = resolve("dsh/bin.js"), node = resolve("node.exe"), home = resolve("dsh-profile");
  const launch = dshLaunch(home, { PIORA_DSH_PATH: path, PIORA_DSH_NODE_PATH: node, DSH_CUA_CONSENT: "allow" });
  assert.equal(launch.command, node);
  assert.deepEqual(launch.args, [path, "--profile", "cua-mcp"]);
  assert.deepEqual(launch.env, { DSH_HOME: home, DSH_CUA_CONSENT: "elicit", DSH_PERMISSION_MODE: "read-only" });
  assert.equal(launch.cwd, home);
  assert.throws(() => dshLaunch(home, { PIORA_DSH_PATH: "project/dsh.cmd" }), /absolute paths/);
});

test("DSH forwards form consent for this session only and ignores unsupported elicitations", async () => {
  const prompt = {
    mode: "form", message: "Permission to access Editor?",
    requestedSchema: { type: "object", required: ["decision"], properties: {
      decision: { type: "string", enum: ["Always allow", "Allow for this session", "Deny", "Always deny"] },
    } },
  };
  const controller = new AbortController();
  const calls = [];
  const consent = async (...args) => { calls.push(args); return true; };
  assert.deepEqual(await dshElicit(prompt, "Editor", consent, controller.signal),
    { action: "accept", content: { decision: "Allow for this session" } });
  assert.deepEqual(calls, [["Editor", prompt.message, controller.signal]]);
  assert.deepEqual(await dshElicit(prompt, "Editor", async () => false, controller.signal), { action: "decline" });
  assert.deepEqual(await dshElicit(prompt, undefined, consent, controller.signal), { action: "decline" });
  assert.deepEqual(await dshElicit({ mode: "url" }, "Editor", consent, controller.signal), { action: "decline" });
  prompt.requestedSchema.properties.decision.enum = ["Always allow", "Always deny"];
  assert.deepEqual(await dshElicit(prompt, "Editor", consent, controller.signal), { action: "decline" });
  assert.equal(calls.length, 1);
  prompt.requestedSchema.properties.decision.enum = ["Allow for this session", "Deny"];
  assert.deepEqual(await dshElicit(prompt, "Editor", async () => { controller.abort(); return true; }, controller.signal),
    { action: "cancel" });
});

// Evaluate only the checked-in programs against an in-memory CUA object. No desktop access.
function fixture(appId = 'C:\\Apps\\editor.exe') {
  const windowId = "w1";
  const window = { appName: "Editor", title: 'notes=END_PIORA', windowId, isOnScreen: true, bounds: { x: 1, y: 2, width: 500, height: 250 } };
  const calls = [];
  const image = { width: 250, height: 125 };
  function windowHandle() {
    let fresh = false;
    const win = { getScreenshot: async () => { fresh = true; return image; } };
    for (const method of ["click", "typeText", "pressKey", "scroll", "drag"]) {
      win[method] = async (...args) => {
        if (["click", "scroll", "drag"].includes(method) && !fresh) throw new Error("SCREENSHOT_REQUIRED");
        calls.push([method, ...args]);
        return { dispatched: true };
      };
    }
    return win;
  }
  const cua = {
    getCapabilities: async () => ({ systemInput: true, sessionLocked: false }),
    listApps: async () => [{ id: appId, displayName: "Editor", isRunning: true }],
    getApp: async id => {
      assert.equal(id, appId);
      return {
        getWindows: async () => [window],
        getWindow: async id => { assert.equal(id, windowId); return windowHandle(); },
      };
    },
  };
  const backend = new DshDesktopBackend(async () => false);
  backend.session.run = async command => {
    const out = { text: "", images: [] };
    const inspect = value => {
      if (value === image) out.images.push({ type: "image", data: "YWJj", mimeType: "image/png" });
      else out.text += value;
    };
    const AsyncFunction = (async () => {}).constructor;
    await new AsyncFunction("cua", "inspect", dshProgram(command).code)(cua, inspect);
    return out;
  };
  return { backend, calls, window, image, cua, target: { appId, appName: window.appName, windowId, title: window.title } };
}

test("DevEco gets real DSH pointer and API keystrokes with a fresh window guard per character", async () => {
  const { backend, calls, target, cua } = fixture("C:\\Apps\\devecostudio64.exe");
  async function send(action) { const frame = await backend.capture(target); await backend.act(target, frame.geometry, action); }
  await send({ kind: "click", x: 4, y: 12, count: 2, button: "left" });
  await send({ kind: "type", text: "Ab1" });
  await send({ kind: "key", keys: ["Ctrl", "S"] });
  await send({ kind: "type", text: "中文" });
  const mode = { useSystemInput: true };
  assert.deepEqual(calls, [
    ["click", [4, 12], { mouseButton: "left", clickCount: 2, ...mode }],
    ["pressKey", "a", ["shift"], mode], ["pressKey", "b", [], mode], ["pressKey", "1", [], mode],
    ["pressKey", "s", ["ctrl"], mode], ["typeText", "中文"],
  ]);
  cua.getCapabilities = async () => ({ systemInput: true, sessionLocked: true });
  await assert.rejects(send({ kind: "type", text: "X" }), /unavailable/);
  assert.equal(calls.length, 6);
});

test("fixed DSH programs return only the selected window and dispatch typed actions as data", async () => {
  const { backend, calls, target } = fixture();
  assert.deepEqual(await backend.list(), [{ ...target, title: "", windowId: "" }]);
  assert.deepEqual(await backend.windows(target.appId), [target]);
  const text = '"); await win.click([999, 999]); //\n中文 ` ${untrusted}';
  for (const action of [
    { kind: "type", text },
    { kind: "click", x: 1, y: 2, button: "left", count: 2 },
    { kind: "key", keys: ["Ctrl", "A"] },
    { kind: "scroll", x: 3, y: 4, direction: "down", amount: 3 },
    { kind: "scroll", x: 5, y: 6, direction: "left", amount: 2 },
    { kind: "drag", fromX: 1, fromY: 2, x: 3, y: 4 },
  ]) {
    const frame = await backend.capture(target);
    assert.deepEqual([frame.width, frame.height], [250, 125]);
    assert.equal(frame.image.toString(), "abc");
    await backend.act(target, frame.geometry, action);
    await assert.rejects(backend.act(target, frame.geometry, action), /Stale/);
  }
  assert.deepEqual(calls, [
    ["typeText", text], ["click", [1, 2], { mouseButton: "left", clickCount: 2 }],
    ["pressKey", "a", ["ctrl"]],
    ["scroll", { x: 3, y: 4, deltaLinesX: 0, deltaLinesY: -3 }],
    ["scroll", { x: 5, y: 6, deltaLinesX: 2, deltaLinesY: 0 }],
    ["drag", [1, 2], [3, 4]],
  ]);
});

test("DSH rejects stale bounds, visibility, foreign windows and arbitrary operations before input", async () => {
  const { backend, calls, target, window, image } = fixture();
  const action = { kind: "click", x: 3, y: 5, button: "left", count: 1 };
  const frame = await backend.capture(target);
  window.bounds.x++;
  await assert.rejects(backend.act(target, frame.geometry, action), /Stale/);
  const second = await backend.capture(target);
  await assert.rejects(backend.act({ ...target, windowId: "other" }, second.geometry, action), /Stale/);
  const third = await backend.capture(target);
  image.width++;
  await assert.rejects(backend.act(target, third.geometry, action), /Stale screenshot/);
  const fourth = await backend.capture(target);
  window.isOnScreen = false;
  await assert.rejects(backend.act(target, fourth.geometry, action), /no longer visible/);
  assert.deepEqual(calls, []);
  assert.throws(() => dshProgram({ kind: "cua_run_code", code: "unexpected()" }), /Unsupported/);
});

test("DSH strips program stacks and permits a new observation without retrying the failed operation", async () => {
  const session = new DshSession(async () => false);
  let calls = 0;
  session.ready = true;
  session.session = { client: { callTool: async () => ++calls === 1
    ? { isError: true, content: [{ type: "text", text: "Stale window\r\n    at C:\\private\\trace.js" }] }
    : { content: [{ type: "text", text: "fresh" }] },
  } };
  await assert.rejects(session.run({ kind: "list" }), { message: "DSH: Stale window" });
  assert.equal(calls, 1);
  assert.equal((await session.run({ kind: "list" })).text, "fresh");
});
