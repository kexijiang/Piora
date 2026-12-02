import type { Frame, Page } from "playwright-core";
import {
  discoverPlaywrightFrames,
  resolvePlaywrightFrameTarget,
  type PlaywrightFrameEntry,
} from "./browser-frames-playwright.ts";

export interface FocusedEditableTarget {
  frameId: string;
  tag: string;
  inputType?: string;
  contentEditable: boolean;
}

interface FrameFocusProbeResult {
  hasFocus: boolean;
  editable: boolean;
  tag?: string;
  inputType?: string;
  contentEditable?: boolean;
  reason?: string;
}

async function probeFrameFocusedEditable(frame: Frame): Promise<FrameFocusProbeResult> {
  if (frame.isDetached()) {
    return { hasFocus: false, editable: false, reason: "frame detached" };
  }
  try {
    return await frame.evaluate((): FrameFocusProbeResult => {
      if (typeof document.hasFocus !== "function" || !document.hasFocus()) {
        return { hasFocus: false, editable: false, reason: "document not focused" };
      }

      let active: Element | null = document.activeElement;
      const visited = new Set<Element>();
      while (active && !visited.has(active)) {
        visited.add(active);
        const shadowActive = active.shadowRoot?.activeElement ?? null;
        if (!shadowActive || shadowActive === active) break;
        active = shadowActive;
      }

      if (!active || !active.isConnected) {
        return { hasFocus: true, editable: false, reason: "no active element" };
      }

      const tag = active.tagName.toLowerCase();
      const role = (active.getAttribute("role") || "").trim().toLowerCase();

      if (
        tag === "body"
        || tag === "html"
        || tag === "iframe"
        || tag === "frame"
        || tag === "button"
        || tag === "select"
        || tag === "a"
        || role === "button"
      ) {
        return { hasFocus: true, editable: false, tag, reason: `focused element is <${tag}>` };
      }

      const htmlEl = active as HTMLElement;
      const disabled = (
        (active as HTMLInputElement).disabled === true
        || active.hasAttribute("disabled")
        || active.getAttribute("aria-disabled") === "true"
        || (typeof active.matches === "function" && active.matches(":disabled"))
        || Boolean(active.closest("[inert]"))
      );
      if (disabled) {
        return { hasFocus: true, editable: false, tag, reason: "focused element is disabled" };
      }

      if (active.getAttribute("aria-readonly") === "true") {
        return { hasFocus: true, editable: false, tag, reason: "focused element is read-only" };
      }

      if (tag === "textarea") {
        const textarea = active as HTMLTextAreaElement;
        if (textarea.readOnly || active.hasAttribute("readonly")) {
          return { hasFocus: true, editable: false, tag, reason: "focused textarea is read-only" };
        }
        return { hasFocus: true, editable: true, tag: "textarea", contentEditable: false };
      }

      if (tag === "input") {
        const input = active as HTMLInputElement;
        if (input.readOnly || active.hasAttribute("readonly")) {
          return { hasFocus: true, editable: false, tag, reason: "focused input is read-only" };
        }
        const rawType = (active.getAttribute("type") || input.type || "text").trim().toLowerCase();
        const editableInputTypes = new Set([
          "",
          "text",
          "password",
          "search",
          "email",
          "url",
          "tel",
          "number",
        ]);
        if (!editableInputTypes.has(rawType)) {
          return {
            hasFocus: true,
            editable: false,
            tag,
            inputType: rawType,
            reason: `focused input type "${rawType}" is not text-editable`,
          };
        }
        return {
          hasFocus: true,
          editable: true,
          tag: "input",
          inputType: rawType || "text",
          contentEditable: false,
        };
      }

      if (htmlEl.isContentEditable === true) {
        return { hasFocus: true, editable: true, tag, contentEditable: true };
      }

      return { hasFocus: true, editable: false, tag, reason: `focused element <${tag}> is not editable` };
    });
  } catch {
    return { hasFocus: false, editable: false, reason: "unable to inspect frame focus" };
  }
}

function buildUnconfirmedFocusError(detail: string, frameId?: string): Error {
  const scope = frameId ? `target frame "${frameId}" does not have a confirmed focused editable element` : "no confirmed focused editable element was found";
  return new Error(
    `Cannot type without ref or selector: ${scope} (${detail}). Take a fresh snapshot to target an input with ref/selector, or use wait_for_user if manual input is required.`,
  );
}

export async function resolveFocusedEditablePlaywrightTarget(
  page: Page,
  options?: { frame?: string },
): Promise<FocusedEditableTarget> {
  const requestedFrame = options?.frame?.trim();
  if (requestedFrame) {
    const resolved = await resolvePlaywrightFrameTarget(page, { frame: requestedFrame });
    const probe = await probeFrameFocusedEditable(resolved.frame);
    if (!probe.hasFocus || !probe.editable || !probe.tag) {
      throw buildUnconfirmedFocusError(probe.reason || "focus not confirmed", resolved.descriptor.id);
    }
    return {
      frameId: resolved.descriptor.id,
      tag: probe.tag,
      ...(probe.inputType ? { inputType: probe.inputType } : {}),
      contentEditable: Boolean(probe.contentEditable),
    };
  }

  const entries: PlaywrightFrameEntry[] = await discoverPlaywrightFrames(page);
  const matches: FocusedEditableTarget[] = [];
  const reasons: string[] = [];

  for (const entry of entries) {
    if (entry.frame.isDetached() || entry.descriptor.inaccessibleReason) {
      continue;
    }
    const probe = await probeFrameFocusedEditable(entry.frame);
    if (probe.hasFocus && probe.editable && probe.tag) {
      matches.push({
        frameId: entry.descriptor.id,
        tag: probe.tag,
        ...(probe.inputType ? { inputType: probe.inputType } : {}),
        contentEditable: Boolean(probe.contentEditable),
      });
    } else if (probe.hasFocus && probe.reason) {
      reasons.push(`${entry.descriptor.id}: ${probe.reason}`);
    }
  }

  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length > 1) {
    const ids = matches.map((match) => match.frameId).join(", ");
    throw new Error(
      `Cannot type without ref or selector: multiple frames reported a focused editable element (${ids}). Specify frame or take a fresh snapshot to target an input with ref/selector, or use wait_for_user.`,
    );
  }

  const detail = reasons.length > 0 ? reasons.join("; ") : "no focused editable input, textarea, or contenteditable element";
  throw buildUnconfirmedFocusError(detail);
}

export async function typeIntoFocusedPlaywrightElement(
  page: Page,
  options: { text: string; frame?: string; submit?: boolean },
): Promise<FocusedEditableTarget> {
  const target = await resolveFocusedEditablePlaywrightTarget(page, {
    ...(options.frame ? { frame: options.frame } : {}),
  });
  await page.keyboard.insertText(options.text);
  if (options.submit) {
    await page.keyboard.press("Enter");
  }
  return target;
}
