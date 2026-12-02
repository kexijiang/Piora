// Cold sessions create their AgentSession on the server when the events route
// or the first command arrives; that setup (model runtime + resource loader)
// can take longer than a default fetch timeout. Keep the connect window wide
// so a slow first start never fails the send.
export const EVENT_STREAM_CONNECT_TIMEOUT_MS = 30_000;
export const EVENT_STREAM_RETRY_DELAY_MS = 150;

export type EventStreamConnectionStatus = "connected" | "timeout" | "closed";
export type EventStreamCloseReason =
  | "manual"
  | "replaced"
  | "unmount"
  | "transport_error"
  | "timeout";

export type EventStreamConnectionResult = {
  status: EventStreamConnectionStatus;
  source: EventSource;
  reason?: EventStreamCloseReason;
};

export type ManagedEventSource = EventSource & {
  closeWithReason?: (reason: EventStreamCloseReason) => void;
};

export class EventStreamConnectionError extends Error {
  constructor(
    public readonly status: Exclude<EventStreamConnectionStatus, "connected">,
    public readonly reason?: EventStreamCloseReason,
  ) {
    super(
      status === "timeout"
        ? "Timed out connecting to the agent event stream. Please try again."
        : "Failed to connect to the agent event stream. Please try again.",
    );
    this.name = "EventStreamConnectionError";
  }
}

export function isEventStreamConnectionError(error: unknown): error is EventStreamConnectionError {
  return error instanceof EventStreamConnectionError
    || (error instanceof Error && error.name === "EventStreamConnectionError");
}

export function shouldRetryEventStreamHandshake(
  result: Pick<EventStreamConnectionResult, "status" | "reason">,
): boolean {
  return result.status === "closed"
    && (result.reason === "transport_error" || result.reason === "replaced");
}

export function logEventStreamHandshakeFailure(details: {
  sid: string;
  status: Exclude<EventStreamConnectionStatus, "connected">;
  reason?: EventStreamCloseReason;
  readyState?: number;
  attempt: number;
  willRetry: boolean;
}): void {
  if (details.reason === "unmount") return;
  console.warn(
    `[pi-web:sse] event stream handshake failed session=${details.sid} status=${details.status} reason=${details.reason ?? "unknown"} readyState=${details.readyState ?? "unknown"} attempt=${details.attempt} retry=${details.willRetry}`,
  );
}

export async function observeEventStreamNonBlocking(
  connect: (sid: string) => Promise<void>,
  sid: string,
  isActive: () => boolean,
): Promise<boolean> {
  if (!isActive()) return false;
  try {
    await connect(sid);
    return true;
  } catch (error) {
    if (isActive() && !isEventStreamConnectionError(error)) throw error;
    return false;
  }
}
