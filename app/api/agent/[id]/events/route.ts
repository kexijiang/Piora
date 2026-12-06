import { createAgentEventTransport } from "@/lib/agent-event-transport";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { resolveOrStartRpcSession } from "@/lib/session-runtime-resolver";
import { createChatCommandEventResponse } from "@/lib/chat-command-events";
import { enqueueStreamFrame, eventStreamQueue } from "@/lib/bounded-event-stream";
import { serverPerfDuration, serverPerfRecord, trackPerfStream } from "@/lib/perf-diagnostic";

export const dynamic = "force-dynamic";

// GET /api/agent/[id]/events - SSE stream of agent events
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const requestAt = performance.now();
  const { id } = await params;
  if (new URL(req.url).searchParams.get("scope") === "commands") return createChatCommandEventResponse(req, id);
  const runtimeProfile = getAgentRuntimeProfile();
  serverPerfRecord("route-sse-start", { sessionId: id });

  const sessionReady = resolveOrStartRpcSession(id, { runtimeProfile })
      .then(({ session }) => session)
      .catch((error) => {
        console.error(`[pi-web] failed to start agent for events: ${error}`);
        return null;
      });

  let cleanup = () => {};
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      let unsubscribe = () => {};
      let untrackPerfStream = () => {};
      const timers: { heartbeat?: ReturnType<typeof setInterval>; metrics?: ReturnType<typeof setInterval> } = {};
      const encoder = new TextEncoder();
      let recordedFirstText = false;
      const transport = createAgentEventTransport((data) => {
        if (closed) return;
        try {
          if (!enqueueStreamFrame(controller, encoder.encode(`data: ${JSON.stringify(data)}\n\n`))) cleanup();
          if (data.type === "connected") serverPerfDuration("route-sse-connected", requestAt, { sessionId: id });
          if (!recordedFirstText) {
            const message = data.message as { role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
            if ((data.type === "message_delta" && data.field === "text" && data.delta)
              || (message?.role === "assistant" && message.content?.some(block => block.type === "text" && block.text))) {
              recordedFirstText = true;
              serverPerfDuration("route-sse-first-text", requestAt, { sessionId: id });
            }
          }
        }
        catch { cleanup(); }
      }, { incremental: new URL(req.url).searchParams.get("transport") === "delta" });
      cleanup = () => {
        if (closed) return;
        closed = true;
        transport.close();
        if (timers.heartbeat) clearInterval(timers.heartbeat);
        if (timers.metrics) clearInterval(timers.metrics);
        unsubscribe();
        untrackPerfStream();
        req.signal.removeEventListener("abort", cleanup);
        try { controller.close(); } catch { /* Already cancelled. */ }
      };
      // Bind cancellation before awaiting startup, including already-aborted requests.
      req.signal.addEventListener("abort", cleanup, { once: true });
      if (req.signal.aborted) { cleanup(); return; }
      const resolved = await sessionReady;
      if (closed) return;
      if (!resolved) {
        transport.push({ type: "error", message: "Failed to start agent session" });
        cleanup();
        return;
      }
      untrackPerfStream = trackPerfStream(id, cleanup);
      transport.push({ type: "connected", sessionId: id, runtimeProfile });
      unsubscribe = resolved.onEvent((event) => transport.push(event));
      if (closed) { unsubscribe(); return; }
      // Seed content and its server-owned rate immediately on session switch
      // or reconnect, including when the model is currently silent.
      const message = resolved.getStreamingMessage();
      if (message) transport.push({ type: "message_update", message });
      if (closed) return;
      timers.metrics = setInterval(() => {
        const streamingMetrics = resolved.getStreamingMetrics();
        if (streamingMetrics) transport.push({ type: "message_metrics", streamingMetrics });
      }, 1_000);
      timers.heartbeat = setInterval(() => {
        if (!closed) {
          try { if (!enqueueStreamFrame(controller, encoder.encode(":\n\n"))) cleanup(); } catch { cleanup(); }
        }
      }, 30_000);
    },
    cancel() { cleanup(); },
  }, eventStreamQueue);

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
