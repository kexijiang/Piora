import type { ExtensionUiRequest } from "@/lib/types";

export type ExtensionDialogRequest = import("@/lib/session-index/dialog-replay").PendingDialog;
type Update = ExtensionDialogRequest | Extract<ExtensionUiRequest, { method: "close" | "request_user_input_state" }>;
export type AnswerStatus = "answered" | "expired" | "unavailable";
type Delivery = "sending" | "unconfirmed";

/** Client-only presentation. Never spread a displayed request into a reply. */
export type Displayed<T> = T & {
  responseState?: { more: number; delivery?: Delivery };
};

interface Item {
  request: ExtensionDialogRequest;
  delivery?: Delivery;
}
interface Snapshot {
  owner?: string;
  dialog: Displayed<ExtensionDialogRequest> | null;
  deadline?: number;
}

function deadline(request: ExtensionDialogRequest) {
  if (request.method === "request_user_input" && (request.paused || request.snoozed)) return;
  return request.expiresAt;
}

/**
 * Match the bridge's FIFO. Only the first prompt is actionable. A close or a
 * late HTTP response may belong to any entry, including one already answered
 * from a different window. Never use a prompt's text as an identifier.
 */
export class DialogQueue {
  private items = new Map<string, Item | undefined>();
  private settled = new Set<string>();
  private state: Snapshot = { dialog: null };
  private listeners = new Set<() => void>();

  constructor(private forgetDraft: (session: string | undefined, id: string) => void) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(owner: string | undefined, now: number) {
    let first: Item | undefined;
    let count = 0;
    let next: number | undefined;
    for (const item of this.items.values()) {
      // Missing at connect time. Reserve its position so a newer prompt
      // cannot become actionable before this one is replayed.
      if (!item) { count++; continue; }
      const at = deadline(item.request);
      // Only the bridge can close a question. If a pause races the local
      // deadline, the same typed answer can reappear with the new clock.
      if (at !== undefined && at <= now) continue;
      if (at !== undefined && (next === undefined || at < next)) next = at;
      if (!count) first = item;
      count++;
    }
    this.state = {
      owner,
      deadline: next,
      dialog: first ? {
        ...first.request,
        responseState: { more: count - 1, delivery: first.delivery },
      } : null,
    };
    for (const listen of this.listeners) listen();
  }

  private remove(id: string) {
    const item = this.items.get(id);
    if (item?.request.method === "request_user_input") this.forgetDraft(this.state.owner, id);
    this.items.delete(id);
    // A close can cross an SSE reconnect's replay. Keep only identifiers.
    this.settled.add(id);
    if (this.settled.size > 256) this.settled.delete(this.settled.values().next().value!);
  }

  reset = () => {
    this.items.clear();
    this.settled.clear();
    this.publish(undefined, Date.now());
  };

  private changeOwner(owner?: string) {
    if (this.state.owner === owner) return;
    this.items.clear();
    this.settled.clear();
  }

  /** Seed a still-empty queue before the first stream is opened. An old
   * state read must never displace a live request, an answer or a draft. */
  seed = (owner: string, requests: readonly ExtensionDialogRequest[]) => {
    if ((this.state.owner !== undefined && this.state.owner !== owner) || this.items.size) return;
    for (const request of requests) {
      if (!this.settled.has(request.id)) this.items.set(request.id, { request });
    }
    if (this.items.size) this.publish(owner, Date.now());
  };

  receive = (event: Update, owner?: string) => {
    this.changeOwner(owner);
    const item = this.items.get(event.id);
    if (event.method === "close") {
      this.remove(event.id);
    } else if (event.method === "request_user_input_state") {
      if (item?.request.method === "request_user_input") item.request = {
        ...item.request, snoozed: event.snoozed, paused: event.paused, expiresAt: event.expiresAt,
      };
    } else if (!this.settled.has(event.id)) {
      // Replaying a request updates its clock without changing its queue
      // position, draft, or a send in progress.
      if (!item) this.items.set(event.id, { request: event });
      else if (item.request.method === event.method) item.request = event;
    }
    this.publish(owner, Date.now());
  };

  /** A reconnect may have missed close events. The server sends IDs first,
   * immediately followed by the outstanding requests on the same stream. */
  reconcile = (ids: unknown, owner?: string) => {
    if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) return;
    this.changeOwner(owner);
    const order = new Set<string>(ids);
    for (const id of this.items.keys()) if (!order.has(id)) this.remove(id);
    const next = new Map<string, Item | undefined>();
    for (const id of order) {
      const item = this.items.get(id);
      if (!this.settled.has(id)) next.set(id, item);
    }
    this.items = next;
    this.publish(owner, Date.now());
  };

  tick = () => this.publish(this.state.owner, Date.now());

  async reply(owner: string, request: ExtensionDialogRequest, send: () => Promise<{ status: AnswerStatus }>) {
    const item = this.items.get(request.id);
    if (owner !== this.state.owner || this.state.dialog !== request || !item || item.delivery === "sending") return;
    const at = deadline(request);
    if (at !== undefined && at <= Date.now()) {
      this.tick();
      return;
    }
    // Synchronous lock, including double clicks before React's next render.
    item.delivery = "sending";
    this.tick();
    try {
      const status = (await send())?.status;
      if (status !== "answered" && status !== "expired" && status !== "unavailable") throw new Error("Missing acknowledgement");
      if (this.items.get(request.id) !== item) return;
      this.remove(request.id);
      this.tick();
      return status;
    } catch {
      if (this.items.get(request.id) !== item) return;
      // No automatic retry. A server-side close can still settle this
      // request after transport loss and must leave its successor alone.
      item.delivery = "unconfirmed";
      this.tick();
    }
  }
}
