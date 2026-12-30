// Runs in a dedicated Worker, with the local production React build prepended.
/* global React */
self.addEventListener("message", async ({ data, ports: [port] }) => {
  const sections = new Map();
  const listeners = new Map();
  const actions = new Map();
  let snapshot = data.snapshot;
  let nextAction = 0;
  let nodes = 0;
  const fail = () => port.postMessage(null);
  self.addEventListener("unhandledrejection", fail);
  self.addEventListener("error", fail);

  function encode(node, depth = 0) {
    if (++nodes > 256 || depth > 12) throw new Error("Section too large");
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(child => encode(child, depth + 1));
    if (!React.isValidElement(node)) throw new Error("Expected a React element");
    const { type, props } = node;
    if (type === React.Fragment) return encode(props.children, depth + 1);
    if (typeof type === "function") return encode(type(props), depth + 1);
    let action;
    if (type === "button" && typeof props.onClick === "function") {
      action = ++nextAction;
      actions.set(action, props.onClick);
    }
    return { type, action, color: props.style?.color, children: encode(props.children, depth + 1) };
  }

  function render(result) {
    actions.clear();
    nodes = 0;
    const views = [];
    for (const section of sections.values()) {
      const { id, order = 0, visible = true, title } = section;
      if (!(typeof visible === "function" ? visible() : visible)) continue;
      views.push({ id, order, title: typeof title === "function" ? title() : title, content: encode(section.render()) });
    }
    const payload = JSON.stringify(views);
    if (payload.length > 32768) throw new Error("Payload too large");
    const effect = typeof result?.run === "string"
      ? JSON.stringify({ run: result.run, payload: result.payload ?? null }) : null;
    if (effect && effect.length > 4096) throw new Error("Action too large");
    port.postMessage({ sections: payload, effect });
  }

  const host = {
    React,
    get state() { return structuredClone(snapshot.state); },
    i18n: {
      get locale() { return snapshot.locale; },
      t: messages => messages[snapshot.locale] ?? messages.en ?? "",
    },
    theme: Object.freeze({ text: "var(--text)", muted: "var(--text-muted)", accent: "var(--accent)" }),
    sessions: { list: () => structuredClone(snapshot.sessions) },
    session: { current: () => structuredClone(snapshot.sessions.find(s => s.id === snapshot.current) ?? null) },
    events: {
      on(name, listener) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        const set = listeners.get(name);
        set.add(listener);
        return () => set.delete(listener);
      },
    },
    register(slot, section) {
      if (slot !== "sidebar.section" || typeof section.render !== "function"
        || sections.size >= 8 || sections.has(section.id)) throw new Error("Invalid sidebar registration");
      sections.set(section.id, section);
    },
  };

  try {
    const url = URL.createObjectURL(new Blob([data.source], { type: "text/javascript" }));
    try {
      const client = await import(url);
      await client.default(host);
    } finally {
      URL.revokeObjectURL(url);
    }
    render();
    port.onmessage = async ({ data: message }) => {
      try {
        if (message.snapshot) {
          snapshot = message.snapshot;
          for (const name of message.events) {
            for (const listener of listeners.get(name) ?? []) await listener();
          }
        } else {
          return render(await actions.get(message.action)?.());
        }
        render();
      } catch { fail(); }
    };
  } catch { fail(); }
}, { once: true });
