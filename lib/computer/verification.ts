import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopAction, DesktopCapture } from "./contracts";

/** These describe the evidence we collected, never the outcome in the app. */
export type Verification = "fresh" | "changed" | "unchanged" | "unstable" | "cached" | "unknown";

/** After a dispatch some editors return the old image for several hundred
 * milliseconds. Two identical copies of the old image are weak evidence.
 * Spend at most one extra capture on this case, without retrying any input. */
export async function sampleAfterInput(
  before: DesktopCapture, capture: () => Promise<DesktopCapture>, signal: AbortSignal,
) {
  const start = performance.now();
  await delay(120, undefined, { signal });
  let last = await capture();
  let gap = 95;
  for (let sample = 2; sample <= 3; sample++) {
    await delay(gap, undefined, { signal });
    const current = await capture();
    const stable = current.geometry === last.geometry && current.image.equals(last.image);
    last = current;
    if (stable) {
      // A slow provider may already have exceeded our grace period.
      const remaining = 500 - (performance.now() - start);
      if (sample === 3 || remaining <= 0 || !current.image.equals(before.image)) {
        return { capture: current, stable: true };
      }
      gap = remaining;
    }
  }
  return { capture: last, stable: false };
}

export type RepeatGuard = { kind: DesktopAction["kind"]; digest?: string };

/** Remember only a digest of one normalized action for the lifetime of its
 * returned frame (including zooms). A fresh observation permits a decision
 * to repeat it. Do not throttle scrolling, navigation or repeated editing
 * keys such as Backspace. A blinking caret alone can make typing look new. */
export function repeatGuard(action: DesktopAction, capture: DesktopCapture, verification?: Verification): RepeatGuard | undefined {
  if (action.kind === "scroll") return;
  if (action.kind === "key") {
    const keys = action.keys.map(key => key.toLowerCase());
    if (!["enter", "return"].includes(keys[keys.length - 1]) &&
        !["ctrl+s", "ctrl+v"].includes(keys.join("+"))) return;
    const last = keys.pop()!;
    action = { kind: "key", keys: [...keys.sort(), last === "return" ? "enter" : last] };
  } else if (action.kind !== "type" && verification === "changed") {
    return;
  } else if (action.kind === "invoke") {
    const controlId = capture.controlIds?.[action.ref];
    if (!controlId) return { kind: "invoke" };
    action = { kind: "invoke", ref: controlId };
  }
  return { kind: action.kind, digest: createHash("sha256").update(JSON.stringify(action)).digest("hex") };
}

export function blocksRepeat(guard: RepeatGuard | undefined, action: DesktopAction, capture: DesktopCapture): boolean {
  if (!guard || guard.kind !== action.kind) return false;
  const next = repeatGuard(action, capture);
  return !!next && (!guard.digest || !next.digest || guard.digest === next.digest);
}
