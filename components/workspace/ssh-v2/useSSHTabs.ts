"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sshErrorText, sshRequest, SSHRequestError } from "@/lib/ssh/client";
import type { SSHSessionSnapshot, SSHSessionSummary } from "@/lib/ssh/types";

export type TerminalAction = "duplicate" | "manual" | "link" | "start" | "stop" | "clear" | "close" | "delete";

export function belongsToScope(session: SSHSessionSummary, scope: string) {
  const owner = scope === "manual" ? undefined : scope;
  return session.ownerSessionId === owner && (!session.agentSessionId || session.agentSessionId === owner);
}

interface Layout {
  active: string;
  columns: string[];
  adding: boolean;
}

function initialLayout(scope: string): Layout {
  const layout: Layout = { active: "", columns: [], adding: false };
  try {
    layout.active = sessionStorage.getItem(`piora:ssh:v1:${scope}`) || "";
    const ids = JSON.parse(sessionStorage.getItem(`piora:ssh:split:${scope}`) || "[]");
    if (Array.isArray(ids) && ids.length === 2 && ids.includes(layout.active) && ids[0] !== ids[1]) layout.columns = ids;
  } catch { /* Storage may be disabled. */ }
  return layout;
}

function reconcile(layout: Layout, sessions: SSHSessionSummary[]): Layout {
  const ids = new Set(sessions.map(s => s.id));
  const columns = layout.columns.filter(id => ids.has(id));
  const active = ids.has(layout.active) ? layout.active : columns[0] || sessions[0]?.id || "";
  // Stay on the form during authentication, even if the registry publishes
  // a pending session before the POST completes.
  return { active, columns: columns.includes(active) ? columns : active ? [active] : [], adding: layout.adding || !active };
}

function select(layout: Layout, id: string): Layout {
  const columns = layout.columns.includes(id) ? layout.columns
    : layout.columns.length === 2 ? layout.columns.map(item => item === layout.active ? id : item) : [id];
  return { active: id, columns, adding: false };
}

export function useSSHTabs(scope: string) {
  const { t } = useI18n();
  const [layout, setLayout] = useState(() => initialLayout(scope));
  const [sessions, setSessions] = useState<SSHSessionSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Record<string, TerminalAction>>({});
  const requests = useRef(new Map<string, AbortController>());
  const revision = useRef(0);
  const query = `?scope=${encodeURIComponent(scope)}`;

  useEffect(() => {
    const abort = new AbortController();
    const receive = (items: SSHSessionSummary[]) => {
      if (abort.signal.aborted) return;
      revision.current++;
      const visible = items.filter(item => belongsToScope(item, scope));
      setSessions(visible);
      setLayout(old => reconcile(old, visible));
      setLoadFailed(false);
      setLoaded(true);
    };
    const refresh = async () => {
      const request = ++revision.current;
      try {
        const data = await sshRequest<{ sessions: SSHSessionSummary[] }>(`/api/ssh/sessions${query}`, { signal: abort.signal });
        // A newer registry frame or local action wins over a slow GET.
        if (request === revision.current) receive(data.sessions);
      } catch {
        if (!abort.signal.aborted && request === revision.current) setLoadFailed(true);
      }
    };
    void refresh();
    const source = new EventSource(`/api/ssh/sessions/events${query}`);
    source.onmessage = event => {
      try {
        const { sessions } = JSON.parse(event.data);
        if (Array.isArray(sessions)) receive(sessions);
      } catch { void refresh(); }
    };
    source.onerror = () => void refresh();
    return () => { abort.abort(); source.close(); };
  }, [scope, query, attempt]);
  useEffect(() => {
    const active = requests.current;
    return () => { for (const controller of active.values()) controller.abort(); };
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      const key = `piora:ssh:v1:${scope}`;
      if (layout.active) sessionStorage.setItem(key, layout.active);
      else sessionStorage.removeItem(key);
      sessionStorage.setItem(`piora:ssh:split:${scope}`, JSON.stringify(layout.columns));
    } catch { /* Keep in-memory selection. */ }
  }, [scope, layout, loaded]);

  const open = (snapshot: SSHSessionSnapshot, beside?: string) => {
    if (!belongsToScope(snapshot, scope)) { setError(t("ssh.linkedOther")); return; }
    revision.current++;
    const { output, ...summary } = snapshot;
    void output;
    setSessions(old => [...old.filter(item => item.id !== summary.id), summary]);
    setLayout(old => beside && old.columns.includes(beside)
      ? { active: summary.id, columns: [beside, summary.id], adding: false }
      : select(old, summary.id));
  };
  const act = async (session: SSHSessionSummary, action: TerminalAction, beside = false) => {
    const { id } = session;
    if (requests.current.has(id) || !belongsToScope(session, scope)) return;
    if (action === "delete" && session.agentSessionId && !window.confirm(t("ssh.confirmCloseLinked"))) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    setPending(old => ({ ...old, [id]: action }));
    setError("");
    const url = `/api/ssh/sessions/${encodeURIComponent(id)}`;
    try {
      const deleting = action === "delete";
      const data = await sshRequest<{ snapshot?: SSHSessionSnapshot }>(url + (deleting ? "" : "/actions") + query, {
        method: deleting ? "DELETE" : "POST",
        ...(!deleting ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) } : {}),
        signal: controller.signal,
      }).catch(cause => {
        if (deleting && cause instanceof SSHRequestError && cause.status === 404) return {};
        throw cause;
      });
      if (controller.signal.aborted) return;
      if (deleting) {
        revision.current++;
        setSessions(old => old.filter(item => item.id !== id));
      } else if (action === "duplicate" && "snapshot" in data && data.snapshot) {
        open(data.snapshot, beside ? id : undefined);
      }
      // Keep the session stream authoritative for input ownership and output.
      // Replaying a POST response here can discard output that arrived first.
    } catch (cause) {
      if (!controller.signal.aborted) setError(`${session.hostName || session.host} · ${sshErrorText(cause, t)}`);
    } finally {
      requests.current.delete(id);
      if (!controller.signal.aborted) setPending(old => { const next = { ...old }; delete next[id]; return next; });
    }
  };
  const view = loaded ? reconcile(layout, sessions) : layout;
  const active = sessions.find(item => item.id === view.active);
  const split = () => {
    if (!active) return;
    const other = sessions.find(item => item.id !== active.id);
    if (view.columns.length === 2) setLayout({ ...view, columns: [active.id] });
    else if (other) setLayout({ ...view, columns: [active.id, other.id] });
    else void act(active, "duplicate", true);
  };
  return {
    sessions, pending, active, loaded, loadFailed, retry: () => setAttempt(n => n + 1),
    error, clearError: () => setError(""), act, open, split, columns: view.columns,
    adding: view.adding, add: () => setLayout({ ...view, adding: true }),
    choose: (id: string) => setLayout(select(view, id)),
  };
}
