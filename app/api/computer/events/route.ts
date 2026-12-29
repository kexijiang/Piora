import { getComputerControl } from "@/lib/computer-control";
import { enqueueStreamFrame, eventStreamQueue } from "@/lib/bounded-event-stream";
import { requireHarmonyDesktopAccess } from "../../harmony/_shared";

export const dynamic = "force-dynamic";

/** Desktop only. Never send the full settings state or tool output here. */
export function GET(request: Request) {
  const denied = requireHarmonyDesktopAccess(request);
  if (denied) return denied;
  const runtime = getComputerControl();
  const encoder = new TextEncoder();
  let dispose: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (line: string) => {
        try {
          if (enqueueStreamFrame(controller, encoder.encode(line + "\n\n"))) return;
        } catch { /* closed by the client */ }
        dispose();
      };
      const emit = () => send("data: " + JSON.stringify(runtime.currentActivity));
      const unsubscribe = runtime.subscribeActivity(emit);
      const heartbeat = setInterval(() => send(":"), 25_000);
      dispose = () => {
        clearInterval(heartbeat);
        unsubscribe();
        request.signal.removeEventListener("abort", dispose);
        try { controller.close(); } catch { /* client closed */ }
      };
      if (request.signal.aborted) return dispose();
      request.signal.addEventListener("abort", dispose, { once: true });
      emit();
    },
    cancel() { dispose(); },
  }, eventStreamQueue);
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
