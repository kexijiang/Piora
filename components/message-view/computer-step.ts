import type { ToolResultMessage } from "../../lib/types";
import { toolResultImages } from "../../lib/message-images";
import { computerAction } from "../../lib/tool-summary";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Older window results stored dispatch/change information in the first text
// block. Read only bounded JSON. Neither this object nor its text is displayed.
function legacyEvidence(result?: ToolResultMessage): Record<string, unknown> {
  const first = result?.content?.[0];
  if (first?.type !== "text" || typeof first.text !== "string" || first.text.length > 8192 || !first.text.startsWith("{")) return {};
  try { return record(JSON.parse(first.text)); } catch { return {}; }
}

function backendName(backend: unknown) {
  switch (backend) {
    case "native": return "Piora Native";
    case "dsh": return "DeepSeek Harness";
    case "winapp CLI": case "Windows-MCP": return backend;
    default: return undefined;
  }
}

function feedback(result: ToolResultMessage | undefined, action: string, hasImage: boolean, active: boolean, preparing: boolean) {
  if (!result || result.isStreaming) {
    if (!active) return { label: "toolSummary.unfinished", tone: "unknown", note: "computerStep.refresh" };
    return { label: preparing && !result ? "toolSummary.preparing" : "command.status.running", tone: "running" };
  }
  const details = record(result.details);
  const legacy: Record<string, unknown> = details.verification ? {} : legacyEvidence(result);
  const dispatch = details.dispatch ?? legacy.dispatch;
  const verification = details.verification ?? legacy.verification;
  const failure = result.isError || details.isError === true;
  if (details.documentChanged) return { label: "computerStep.unknown", tone: "warning", note: "computerStep.wrongTab" };
  if (failure && !dispatch) {
    const first = result.content?.[0];
    const error = first?.type === "text" && typeof first.text === "string" ? first.text.slice(0, 160) : "";
    if (error.includes("Repeat blocked. No new input sent.")) return { label: "computerStep.blocked", tone: "warning", note: "computerStep.refresh" };
    if (error.includes("The user paused desktop control.")) return { label: "computerStep.interrupted", tone: "warning", note: "computerStep.refresh" };
    if (error.includes("Stale frame.")) return { label: "computerStep.stale", tone: "warning", note: "computerStep.refresh" };
    if (error.includes("Window is not in front.")) return { label: "computerStep.foreground", tone: "warning", note: "computerStep.focus" };
    if (error.includes("Application access declined.")) return { label: "computerStep.denied", tone: "error" };
  }
  if (dispatch === "unknown" || verification === "unknown" || (failure && dispatch === "sent")) {
    return { label: "computerStep.unknown", tone: "warning", note: "computerStep.refresh" };
  }
  if (failure) return { label: "command.status.failed", tone: "error", note: "computerStep.refresh" };
  if (hasImage) {
    if (action === "zoom" || verification === "cached") return { label: "computerStep.cached", note: "computerStep.zoom" };
    if (verification === "unstable") return { label: "computerStep.unstable", tone: "warning", note: "computerStep.refresh" };
    if (verification === "unchanged" || (verification == null && legacy.changed === false)) {
      return { label: "computerStep.unchanged", tone: dispatch === "sent" ? "warning" : undefined, note: "computerStep.refresh" };
    }
    if (verification === "changed" || (verification == null && legacy.changed === true)) {
      return { label: "computerStep.changed", note: dispatch === "sent" ? "computerStep.review" : undefined };
    }
    if (dispatch !== "sent") return { label: "computerStep.fresh" };
  }
  if (dispatch === "sent") return { label: "computerStep.sent", note: hasImage ? "computerStep.review" : "computerStep.refresh" };
  return { label: "computerStep.received" };
}

export function computerStep(input: unknown, result?: ToolResultMessage, active = false, preparing = false) {
  const details = record(result?.details);
  const action = computerAction(input, details);
  const images = toolResultImages(result);
  const route = details.route === "uia" ? "computerStep.viaUia" : details.route === "foreground" ? "computerStep.viaForeground"
    : details.route === "window" ? "computerStep.viaWindow" : undefined;
  return { action, backend: backendName(details.backend), images, route, recovery: details.recovery === true,
    ...feedback(result, action, !!images.length, active, preparing) } as const;
}
