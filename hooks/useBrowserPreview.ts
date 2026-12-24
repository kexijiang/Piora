"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BrowserPreviewState, PreviewSize } from "@/lib/browser/preview-contract";
import { refreshBrowserPreview, subscribeBrowserPreview } from "@/lib/browser/preview-signals";
import { useLaboratorySettings } from "./useLaboratorySettings";

type Options = {
  sessionId?: string; visible: boolean; busy: boolean; size: PreviewSize | null;
  toolCallId?: string; currentOnly?: boolean;
};
type Issue = "frame" | "unavailable" | "take" | "return" | null;
type Activity = { key: string; state: BrowserPreviewState };
function identity(state: BrowserPreviewState) {
  return JSON.stringify([state.runId, state.previewId, state.toolCallId, state.pageToken]);
}

async function readFrame(url: string, state: BrowserPreviewState, size: PreviewSize, signal: AbortSignal) {
  const response = await fetch(url + "/frame", { cache: "no-store", signal, headers: {
    "X-Preview-Run": state.runId, "X-Preview-Id": state.previewId, "X-Preview-Page": state.pageToken!,
    "X-Preview-Call": state.toolCallId, "X-Preview-Size": size,
  } });
  if (response.status === 409 || response.status === 404) return null;
  if (!response.ok || response.headers.get("X-Preview-Page") !== state.pageToken
    || response.headers.get("X-Preview-Id") !== state.previewId
    || response.headers.get("Content-Type") !== "image/jpeg") throw new Error("Frame unavailable");
  const objectUrl = URL.createObjectURL(await response.blob());
  try {
    const img = new Image();
    img.alt = "";
    img.draggable = false;
    img.dataset.browserPreviewFrame = "";
    img.src = objectUrl;
    await img.decode();
    signal.throwIfAborted();
    return img;
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

/** A mounted card subscribes only to its own prompt. The panel watches ownership without requesting pixels. */
export function useBrowserPreview({ sessionId, visible, busy, size, toolCallId, currentOnly }: Options) {
  const { browserPreviewEnabled: enabled, ready } = useLaboratorySettings();
  const url = sessionId && visible && busy ? "/api/agent/" + encodeURIComponent(sessionId) + "/browser-preview" : "";
  const key = JSON.stringify([url, toolCallId, currentOnly]);
  const [binding, setBinding] = useState<Activity | null>(null);
  const [frame, setFrame] = useState<{ id: string; image: HTMLImageElement; size: PreviewSize } | null>(null);
  const [error, setError] = useState<Issue>(null);
  const [pending, setPending] = useState(false);
  const changing = useRef(false);
  const activity = binding?.key === key && url && (enabled || binding.state.phase === "human") ? binding.state : null;
  // If the switch changes during a handoff, keep Return available. An open
  // native panel can also recover an existing handoff after a refresh.
  const observe = enabled || pending || activity?.phase === "human" || (ready && !toolCallId);
  const frameImage = enabled && !pending && size && activity?.canPreview && frame?.id === identity(activity) ? frame.image : null;
  // Zoom changes the resolution of the next capture, not the lifetime of the
  // authorized frame. Going offscreen or folding still releases it immediately.
  const wantsFrame = size !== null;
  const requestedSize = useEffectEvent(() => size);

  useEffect(() => {
    if (!sessionId || !url || !observe) return;
    let controller: AbortController;
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let held: typeof frame = null;
    let lastCapture = -Infinity;
    const clear = () => {
      clearTimeout(expiry);
      if (held) URL.revokeObjectURL(held.image.src);
      held = null;
      setFrame(null);
    };
    async function read(signal: AbortSignal) {
      let delay = enabled && wantsFrame ? 500 : 1800;
      let fetchingFrame = false;
      const started = performance.now();
      try {
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
        const response = await fetch(url, { signal: timeout, cache: "no-store" });
        if (!response.ok) throw new Error("Preview unavailable");
        const state: BrowserPreviewState | null = response.status === 204 ? null : await response.json();
        if (signal.aborted) return;
        if (!state || (!enabled && state.phase !== "human") ||
          (toolCallId && !(currentOnly ? state.toolCallId === toolCallId : state.callIds.includes(toolCallId)))) {
          if (!enabled) delay = 0;
          clear();
          setBinding(null);
          return;
        }
        setBinding({ key, state });
        setError(value => value === "unavailable" || (value === "take" && state.phase === "human")
          || (value === "return" && state.phase !== "human") ? null : value);
        const id = identity(state);
        if (held?.id !== id || !state.canPreview) clear();
        if (state.phase === "idle" || state.phase === "human" || state.phase === "private") delay = 1200;
        const size = requestedSize();
        if (!enabled || !size || !state.canPreview || !state.pageToken || changing.current || (held?.size === size && state.phase === "idle")) return;
        delay = size === "expanded" ? 250 : 500;
        // The faster expanded poll may still be scheduled when zooming out.
        // Respect the thumbnail cadence instead of issuing a throttled capture.
        const wait = delay - (performance.now() - lastCapture);
        if (held && wait > 0) { delay = Math.ceil(wait); return; }
        fetchingFrame = true;
        const next = await readFrame(url, state, size, timeout);
        lastCapture = performance.now();
        const remaining = (state.frameRemainingMs ?? 10_000) - (performance.now() - started);
        if (!next || signal.aborted || changing.current || remaining <= 0) {
          if (next) URL.revokeObjectURL(next.src);
          if (!signal.aborted) clear();
          return;
        }
        if (held) URL.revokeObjectURL(held.image.src);
        clearTimeout(expiry);
        expiry = setTimeout(clear, remaining);
        held = { id, image: next, size };
        setFrame(held);
        setError(value => value === "frame" || value === "unavailable" ? null : value);
      } catch {
        if (!signal.aborted) {
          clear();
          if (!fetchingFrame) setBinding(null);
          setError(fetchingFrame ? "frame" : "unavailable");
          delay = 2000;
        }
      } finally {
        if (!signal.aborted && delay) timer = setTimeout(() => void read(signal), delay);
      }
    }
    function wake() {
      controller?.abort();
      clearTimeout(timer);
      clear();
      if (document.visibilityState === "hidden") { setBinding(null); return; }
      controller = new AbortController();
      void read(controller.signal);
    }
    const unsubscribe = subscribeBrowserPreview(sessionId, wake);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      controller?.abort();
      clearTimeout(timer);
      clear();
      unsubscribe();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [key, url, sessionId, toolCallId, currentOnly, enabled, wantsFrame, observe]);

  function reopen() { window.dispatchEvent(new CustomEvent("piora:open-agent-browser", { detail: { sessionId } })); }
  async function control(action: "take" | "return") {
    if (!activity?.pageToken || changing.current) return;
    const { runId, previewId, pageToken, toolCallId } = activity;
    changing.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(url + "/control", { method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ action, runId, previewId, pageToken, toolCallId }) });
      if (response.status !== 204) throw new Error("Control unavailable");
      if (action === "take") reopen();
    } catch { setError(action); }
    finally {
      changing.current = false;
      setPending(false);
      refreshBrowserPreview(sessionId);
    }
  }
  return { activity, frameImage, enabled, error, pending, reopen, retry: () => { setError(null); refreshBrowserPreview(sessionId); },
    takeOver: () => void control("take"), returnControl: () => void control("return") };
}
