export type SidebarClient = { id: string; source: string; state?: unknown };
export type SidebarSnapshot = {
  locale: string;
  state: unknown;
  current: string | null;
  sessions: { id: string; name: string; messageCount: number }[];
};
export type Section = { id: string; title: string; order: number; content: unknown };

// The iframe supplies an opaque origin and a network-denying CSP. Only this
// bootstrap runs in its DOM. Transfer a private port directly to the Worker.
function sandboxDocument() {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<script nonce="${nonce}">
addEventListener("message", ({ data, ports: [port], source }) => {
  if (source !== parent || !port) return;
  try {
    const url = URL.createObjectURL(new Blob([data.runtime], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    addEventListener("pagehide", () => worker.terminate(), { once: true });
    worker.postMessage({ source: data.source, snapshot: data.snapshot }, [port]);
  } catch { port.postMessage(null); }
}, { once: true });
</script>`;
}

function parseSections(payload: unknown): Section[] {
  if (typeof payload !== "string" || payload.length > 32768) throw new Error();
  const value = JSON.parse(payload);
  if (!Array.isArray(value) || value.length > 8) throw new Error();
  const ids = new Set();
  for (const section of value) {
    if (typeof section?.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(section.id)
      || ids.has(section.id) || typeof section.title !== "string" || !section.title.trim()
      || section.title.length > 100 || !Number.isFinite(section.order)) throw new Error();
    ids.add(section.id);
  }
  return value;
}

export function mountSidebarClient(client: SidebarClient, runtime: string, initial: Omit<SidebarSnapshot, "state">,
  publish: (views: Section[] | null, actionFailed?: boolean) => void) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = sandboxDocument();
  const { port1, port2 } = new MessageChannel();
  let disposed = false;
  let busy = true;
  let clicked = false;
  let posting = false;
  const controller = new AbortController();
  let snapshot: SidebarSnapshot = { ...initial, state: client.state ?? null };
  let sent = snapshot;
  let timer = window.setTimeout(fail, 5000);

  function dispose() {
    disposed = true;
    controller.abort();
    window.clearTimeout(timer);
    port1.close();
    frame.remove();
  }

  function fail() {
    if (disposed) return;
    dispose();
    publish(null);
  }

  function send(action?: number) {
    if (disposed || busy || posting) return;
    const events: string[] = [];
    if (sent.sessions !== snapshot.sessions) events.push("sessions.changed");
    if (sent.current !== snapshot.current) events.push("session.changed");
    if (sent.locale !== snapshot.locale) events.push("locale.changed");
    if (sent.state !== snapshot.state) events.push("state.changed");
    if (!events.length && action === undefined) return;
    busy = true;
    clicked = action !== undefined;
    timer = window.setTimeout(fail, 3000);
    port1.postMessage(action === undefined ? { snapshot, events } : { action });
    if (action === undefined) sent = snapshot;
  }

  port1.onmessageerror = fail;
  port1.onmessage = async ({ data }) => {
    if (disposed) return;
    if (!busy) return fail();
    window.clearTimeout(timer);
    busy = false;
    try {
      const sections = parseSections(data?.sections);
      let actionFailed = false;
      if (data.effect != null) {
        // The worker cannot choose another client or send an effect on mount,
        // on a snapshot update, or without a pending button click.
        if (!clicked || typeof data.effect !== "string" || data.effect.length > 4096) return fail();
        const { run, payload } = JSON.parse(data.effect);
        if (typeof run !== "string") return fail();
        posting = true;
        try {
          const response = await fetch("/api/plugins/sidebar/action", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ plugin: client.id, action: run, payload }),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
          });
          actionFailed = !response.ok;
        } catch { actionFailed = true; }
        posting = false;
        if (disposed) return;
      }
      publish(sections, actionFailed);
    } catch { return fail(); }
    send();
  };
  frame.onload = () => {
    if (!disposed) frame.contentWindow?.postMessage({ runtime, source: client.source, snapshot: sent }, "*", [port2]);
  };
  document.body.append(frame);
  return {
    dispose,
    update(next: Omit<SidebarSnapshot, "state">) { snapshot = { ...next, state: snapshot.state }; send(); },
    updateState(state: unknown) {
      if (disposed || JSON.stringify(snapshot.state) === JSON.stringify(state)) return;
      snapshot = { ...snapshot, state };
      send();
    },
    click: (action: number) => send(action),
  };
}
