import type { DesktopAction } from "./contracts";

export type DshCommand =
  | { kind: "list" }
  | { kind: "windows"; appId: string }
  | { kind: "capture"; appId: string; windowId: string }
  | { kind: "act"; appId: string; windowId: string; geometry: string; width: number; height: number; action: DesktopAction };

// DSH exposes a TypeScript REPL. Keep ALL executable text here, selected only
// from constants. Even app ids, window titles and typed text are JSON data.
const list = `
const apps = await cua.listApps();
send(apps.filter(a => a.isRunning).map(a => ({ appId: a.id, appName: a.displayName ?? a.name })));
`;
const selectApp = `
if (!(await cua.listApps()).some(a => a.isRunning && a.id === q.appId)) throw new Error("Application no longer running");
const app = await cua.getApp(q.appId);
`;
const windows = selectApp + `
send((await app.getWindows()).filter(w => w.isOnScreen && w.onCurrentSpace !== false).map(w => ({
  appId: q.appId, appName: w.appName, title: w.title, windowId: w.windowId
})));
`;
const selectWindow = selectApp + `
const geometry = async () => {
  const w = (await app.getWindows()).find(w => w.windowId === q.windowId && w.isOnScreen && w.onCurrentSpace !== false);
  if (!w) throw new Error("Window is no longer visible. Observe again.");
  return JSON.stringify([q.appId, w.windowId, w.title, w.bounds]);
};
const before = await geometry();
const win = await app.getWindow(q.windowId);
`;
const capture = selectWindow + `
const image = await win.getScreenshot();
if (before !== await geometry()) throw new Error("Window changed during capture. Observe again.");
send({ geometry: before, title: JSON.parse(before)[2], width: image.width, height: image.height });
inspect(image);
`;
const act = selectWindow + `
if (q.geometry !== before) throw new Error("Stale window. Observe again.");
const a = q.action;
// DevEco's Java editor ignores window messages. Only this known target
// uses DSH's foreground route, which has its own interactive consent.
const editor = q.appId.split(String.fromCharCode(92)).at(-1).toLowerCase() === "devecostudio64.exe";
const physicalText = editor && a.kind === "type" && /^[a-zA-Z0-9]{1,64}$/.test(a.text);
const system = editor && (physicalText || ["click", "drag", "key"].includes(a.kind));
if (system) {
  const caps = await cua.getCapabilities();
  if (!caps.systemInput || caps.sessionLocked !== false) throw new Error("Foreground input unavailable. Check the desktop.");
}
if (a.kind === "click" || a.kind === "drag" || a.kind === "scroll") {
  // Absolute coordinates must reference a screenshot on this exact CUA handle.
  // Never dispatch if the provider changed its encoded size or the window moved.
  const fresh = await win.getScreenshot();
  if (fresh.width !== q.width || fresh.height !== q.height || before !== await geometry()) {
    throw new Error("Stale screenshot. Observe again.");
  }
}
let result;
switch (a.kind) {
  case "click": result = await win.click([a.x, a.y], { mouseButton: a.button, clickCount: a.count, ...(system ? { useSystemInput: true } : {}) }); break;
  case "drag": result = await win.drag([a.fromX, a.fromY], [a.x, a.y], ...(system ? [{ useSystemInput: true }] : [])); break;
  case "type":
    if (!physicalText) result = await win.typeText(a.text);
    else for (const ch of a.text) {
      if (before !== await geometry()) throw new Error("Editor changed during input. Verify before continuing.");
      result = await win.pressKey(ch.toLowerCase(), /[A-Z]/.test(ch) ? ["shift"] : [], { useSystemInput: true });
      if (!result.dispatched || result.foregroundChanged) throw new Error("Uncertain editor input. Verify before continuing.");
    }
    break;
  case "key": result = await win.pressKey(a.keys.at(-1).toLowerCase(), a.keys.slice(0, -1).map(k => k.toLowerCase()), ...(system ? [{ useSystemInput: true }] : [])); break;
  case "scroll": result = await win.scroll({
    x: a.x, y: a.y,
    deltaLinesX: a.direction === "left" ? a.amount : a.direction === "right" ? -a.amount : 0,
    deltaLinesY: a.direction === "up" ? a.amount : a.direction === "down" ? -a.amount : 0,
  }); break;
  default: throw new Error("Unsupported DSH action");
}
send({ dispatched: result.dispatched });
`;

const programs = { list, windows, capture, act };
const descriptions = {
  list: "List running applications.",
  windows: "List visible windows of the selected application.",
  capture: "Capture the selected application window.",
  act: "Check the window geometry and dispatch one input action.",
};

export function dshProgram(command: DshCommand) {
  if (!Object.hasOwn(programs, command.kind)) throw new Error("Unsupported DSH operation");
  const data = JSON.stringify(JSON.stringify(command));
  return {
    code: `{
const q = JSON.parse(${data});
const send = value => inspect("PIORA_RESULT=" + encodeURIComponent(JSON.stringify(value)) + "=END_PIORA");
${programs[command.kind]}
}`,
    description: descriptions[command.kind], timeoutMs: 120_000,
  };
}

export function dshResult(text: string): unknown {
  const encoded = text.match(/PIORA_RESULT=([^=]+)=END_PIORA/)?.[1];
  if (!encoded) throw new Error("Missing structured DSH result. Observe again before any input.");
  return JSON.parse(decodeURIComponent(encoded));
}
