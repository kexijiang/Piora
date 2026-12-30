"use client";

import { Component, createElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import { mountSidebarClient, type Section, type SidebarClient } from "@/lib/sidebar-plugins/host";
import styles from "./SidebarPlugins.module.css";

type Catalog = { clients: SidebarClient[]; runtime: string };
type Mounted = ReturnType<typeof mountSidebarClient>;
type View = { sections: Section[] | null; actionFailed: boolean };

const tags = new Set(["div", "span", "p", "strong", "small", "em", "ul", "li", "button", "br"]);
const colors = new Set(["var(--accent)", "var(--text)", "var(--text-muted)"]);

// Treat everything from the worker as untrusted. Never spread its props into
// the DOM, even on a known tag. Events can only go back to the originating port.
function renderNode(node: unknown, click: Mounted["click"], depth = 0, key = 0): ReactNode {
  if (depth > 12) throw new Error("Sidebar section too deep");
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map((item, i) => renderNode(item, click, depth + 1, i));
  if (!node || typeof node !== "object") throw new Error("Invalid sidebar node");
  const { type, color, action, children } = node as Record<string, unknown>;
  if (typeof type !== "string" || !tags.has(type)) throw new Error("Unsupported sidebar tag");
  if (type === "br") return <br key={key} />;
  const style = typeof color === "string" && colors.has(color) ? { color } : undefined;
  const button = type === "button" ? {
    type: "button", onClick: () => { if (typeof action === "number") click(action); },
  } : {};
  return createElement(type, { key, style, ...button }, renderNode(children, click, depth + 1));
}

class SectionBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function SectionBody({ content, click }: { content: unknown; click: Mounted["click"] }) {
  return renderNode(content, click);
}

export function SidebarPlugins({ sessions, current }: { sessions: SessionInfo[]; current: string | null }) {
  const { locale, t } = useI18n();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [views, setViews] = useState(new Map<string, View>());
  const mounted = useRef(new Map<string, Mounted>());
  const summaries = useMemo(() => catalog?.clients.length
    ? sessions.map(({ id, name, messageCount }) => ({ id, name: name ?? "", messageCount })) : [], [catalog, sessions]);
  const snapshot = useMemo(() => ({
    sessions: summaries,
    current: summaries.some(session => session.id === current) ? current : null,
    locale,
  }), [summaries, current, locale]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/plugins/sidebar", { signal: controller.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!controller.signal.aborted && Array.isArray(data?.clients) && data.clients.length && typeof data.runtime === "string") {
          setCatalog(data);
        }
      }).catch(() => { /* Optional clients must never block navigation. */ });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!catalog) return;
    for (const client of catalog.clients) {
      const previous = mounted.current.get(client.id);
      if (previous) {
        previous.update(snapshot);
        continue;
      }
      const publish = (sections: Section[] | null, actionFailed = false) =>
        setViews(old => new Map(old).set(client.id, { sections, actionFailed }));
      try { mounted.current.set(client.id, mountSidebarClient(client, catalog.runtime, snapshot, publish)); }
      catch { publish(null); }
    }
  }, [catalog, snapshot]);

  useEffect(() => {
    if (!catalog) return;
    const controller = new AbortController();
    let pending = false;
    async function poll() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch("/api/plugins/sidebar?states=1", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        });
        if (!response.ok) return;
        const { states } = await response.json();
        if (controller.signal.aborted || !states) return;
        for (const [id, client] of mounted.current) client.updateState(Object.hasOwn(states, id) ? states[id] : null);
      } catch { /* Keep the last good snapshot and retry on the next poll. */ }
      finally { pending = false; }
    }
    const timer = window.setInterval(poll, 2500);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [catalog]);

  useEffect(() => {
    const clients = mounted.current;
    return () => {
      for (const client of clients.values()) client.dispose();
      clients.clear();
    };
  }, []);

  const sections = Array.from(views).flatMap(([plugin, { sections, actionFailed }]) =>
    (sections ?? [{ id: "error", title: plugin, order: 0, content: null }]).map((entry, index) =>
      ({ ...entry, plugin, actionFailed: actionFailed && index === 0 })));
  if (!sections.length) return null;
  sections.sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin) || a.id.localeCompare(b.id));
  const fallback = <small>{t("sidebar.pluginUnavailable")}</small>;
  return <div className={styles.plugins} data-sidebar-plugins="">
    {sections.map(({ plugin, id, title, content, actionFailed }) => (
      <section key={plugin + ":" + id} aria-label={title}>
        <h3>{title}</h3>
        {actionFailed && <small role="alert">{t("sidebar.pluginActionFailed")}</small>}
        <SectionBoundary fallback={fallback}>
          {content === null ? fallback : <SectionBody content={content} click={action => mounted.current.get(plugin)?.click(action)} />}
        </SectionBoundary>
      </section>
    ))}
  </div>;
}
