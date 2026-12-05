"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSessionMetadata } from "@/lib/session-catalog-client";
import { SESSION_HISTORY_CHANGED_EVENT } from "@/lib/session-prefetch";
import type { TaskRuntimeSnapshot } from "@/lib/task-status";
import type { SessionInfo } from "@/lib/types";

export function useActivitySessions(active: boolean, catalog: SessionInfo[], snapshots: readonly TaskRuntimeSnapshot[]) {
  const [extra, setExtra] = useState<SessionInfo[]>([]);
  const byId = useMemo(() => new Set(catalog.map(session => session.id)), [catalog]);
  const missing = active ? JSON.stringify(snapshots.filter(item => !byId.has(item.id)).map(item => item.id).sort()) : "[]";
  useEffect(() => {
    const ids = JSON.parse(missing) as string[];
    if (!ids.length) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => void fetchSessionMetadata(ids, controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setExtra(items);
      if (items.length < ids.length) retry = setTimeout(load, 5_000);
    }).catch(() => {
      if (!controller.signal.aborted) retry = setTimeout(load, 5_000);
    });
    load();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [missing]);

  return useMemo(() => {
    if (!extra.length) return catalog;
    const activeIds = new Set(snapshots.map(snapshot => snapshot.id));
    return [...catalog, ...extra.filter(session => activeIds.has(session.id) && !byId.has(session.id))];
  }, [byId, catalog, extra, snapshots]);
}

type PreviewEntry = { modified: string; text: string };
const PREVIEW_BATCH = 32;
const PREVIEW_CACHE_SIZE = 192;

export function useActivityPreviews(active: boolean, sessions: readonly SessionInfo[]) {
  const [previews, setPreviews] = useState<Map<string, PreviewEntry>>(() => new Map());
  const revision = useRef(0);
  const [invalidation, setInvalidation] = useState(0);
  const targets = active ? sessions.filter(session => previews.get(session.id)?.modified !== session.modified) : [];
  const pending = JSON.stringify(targets.map(({ id, modified }) => ({ id, modified })));

  useEffect(() => {
    const invalidate = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      setPreviews(previous => {
        if (!previous.has(id)) return previous;
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
      setInvalidation(++revision.current);
    };
    window.addEventListener(SESSION_HISTORY_CHANGED_EVENT, invalidate);
    return () => window.removeEventListener(SESSION_HISTORY_CHANGED_EVENT, invalidate);
  }, []);

  useEffect(() => {
    const missing = JSON.parse(pending) as Pick<SessionInfo, "id" | "modified">[];
    const generation = invalidation;
    if (!missing.length) return;
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const updated: [string, PreviewEntry][] = [];
      for (let start = 0; start < missing.length && !controller.signal.aborted; start += PREVIEW_BATCH) {
        const batch = missing.slice(start, start + PREVIEW_BATCH);
        const versions = new Map(batch.map(session => [session.id, session.modified]));
        const query = new URLSearchParams({ view: "activity-preview" });
        for (const id of versions.keys()) query.append("sessionId", id);
        const response = await fetch("/api/sessions?" + query, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not read the activity previews");
        const { items } = await response.json() as { items: { id: string; text: string }[] };
        for (const item of items) {
          const modified = versions.get(item.id);
          if (modified !== undefined) updated.push([item.id, { modified, text: item.text }]);
        }
      }
      if (controller.signal.aborted || generation !== revision.current) return;
      if (!updated.length) { retryTimer = setTimeout(retry, 5_000); return; }
      setPreviews(previous => {
        const next = new Map(previous);
        for (const [id, entry] of updated) { next.delete(id); next.set(id, entry); }
        while (next.size > PREVIEW_CACHE_SIZE) next.delete(next.keys().next().value!);
        return next;
      });
    };
    const retry = () => void load().catch(() => {
      if (!controller.signal.aborted) retryTimer = setTimeout(retry, 5_000);
    });
    // Scrolling quickly should wait until the newly visible rows settle.
    retryTimer = setTimeout(retry, 120);
    return () => { controller.abort(); clearTimeout(retryTimer); };
  }, [pending, invalidation]);
  return previews;
}
