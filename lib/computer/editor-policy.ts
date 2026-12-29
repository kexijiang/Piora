import type { DesktopAction, DesktopCapture, DesktopWindow } from "./contracts";

const executable = (target: DesktopWindow) =>
  (target.appId.split(/[\\/]/).length > 1 ? target.appId.split(/[\\/]/).at(-1)! : target.appName)
    .toLowerCase().replace(/\.exe$/, "");

export function isProjectEditor(target: DesktopWindow) {
  return /^(devecostudio64|deveco studio|studio64|idea64|pycharm64|webstorm64|clion64|rider64)$/.test(executable(target));
}

export function needsSaveConsent(target: DesktopWindow, action: DesktopAction) {
  if (action.kind !== "key") return false;
  const chord = action.keys.join("+").toLowerCase();
  return isProjectEditor(target) && /^(ctrl\+s|ctrl\+shift\+s|shift\+ctrl\+s)$/.test(chord);
}

export function dshForegroundInput(appId: string, action: DesktopAction) {
  return /[\\/]devecostudio64\.exe$/i.test(appId) && (action.kind === "click" || action.kind === "drag" ||
    action.kind === "key" || (action.kind === "type" && /^[a-zA-Z0-9]{1,64}$/.test(action.text)));
}

function documentKey(title: string) {
  // Ignore only unsaved decorators. Preserve the file, path, case and project.
  return title.trim().replace(/^[*●]\s*/, "").replace(/\s*[*●](?= - |$)/, "");
}

export function documentChanged(target: DesktopWindow, capture: DesktopCapture) {
  if (!capture.title || !target.title) return false;
  if (!isProjectEditor(target) && !/^(wps|et|wpp|winword|excel|powerpnt|wps office)$/.test(executable(target))) return false;
  return documentKey(target.title) !== documentKey(capture.title);
}

/** Only a unique, fully visible native button hit can become an Invoke.
 * Preserve text selection, right clicks and any ambiguous hit as-is. */
export function resolveButton(action: DesktopAction, frame: DesktopCapture): DesktopAction {
  if (action.kind !== "click" || action.button !== "left" || action.count !== 1 || !frame.buttons) return action;
  const hits = frame.buttons.filter(b => action.x >= b.left && action.y >= b.top &&
    action.x < b.left + b.width && action.y < b.top + b.height);
  if (hits.length !== 1 || !frame.controlIds?.[hits[0].ref]) return action;
  const b = hits[0];
  // Leave split-button arrows and border pixels to the coordinate path.
  if (Math.abs(action.x - b.left - b.width / 2) > b.width * .32 ||
      Math.abs(action.y - b.top - b.height / 2) > b.height * .32) return action;
  return { kind: "invoke", ref: b.ref };
}

/** No input, document names or screenshots are retained here. */
export class InputRecovery {
  private failures = 0;
  private last?: DesktopAction["kind"];

  record(kind: DesktopAction["kind"], reliable: boolean) {
    if (reliable) { this.failures = 0; this.last = undefined; return; }
    this.last = kind;
    this.failures++;
  }

  guidance() {
    if (!this.failures) return;
    if (this.failures >= 3) return "Stop input. Ask the user to take over this step, then observe again.";
    if (this.failures === 1) return "Verify focus, active document and visible selection. Do not resend uncertain input.";
    if (this.last === "click" || this.last === "drag" || this.last === "invoke") {
      return "Repeated targeting failure. Observe, then use a different method: a control ref if available, zoom and select by keyboard, or ask the user. Do not click the same point.";
    }
    return "Repeated edit failure. Check the active tab, popup, selection and input method. Do not type or save again until the actual result is known.";
  }
}
