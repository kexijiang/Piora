import { CURRENT_SESSION_VERSION, type SessionManager } from "@earendil-works/pi-coding-agent";
import { randomBytes } from "node:crypto";
import { appendEntry, newMetadata } from "../read-runtime/session-index-records.mjs";
import { sessionPageFromIndex, timeline } from "../read-runtime/session-history.mjs";
import type { SessionEntry } from "../types";

type Node = NonNullable<ReturnType<typeof appendEntry>>;
type LiveManager = Pick<SessionManager, "getEntries" | "getHeader" | "getLeafId"> & Partial<Pick<SessionManager, "getEntryCount">>;
type LiveIndex = {
  metadata: ReturnType<typeof newMetadata>;
  nodes: Map<string, Node>;
  entries: Map<string, SessionEntry>;
  count: number;
  last?: SessionEntry;
  generation: string;
  headerId?: string;
};
const liveIndexes = new WeakMap<LiveManager, LiveIndex>();

function snapshot(manager: LiveManager, generationOverride?: string) {
  const header = manager.getHeader();
  let cache = liveIndexes.get(manager);
  const count = manager.getEntryCount?.();
  if (!cache || cache.headerId !== header?.id || cache.count !== count || generationOverride) {
    const entries = manager.getEntries() as unknown as SessionEntry[];
    if (!cache || cache.headerId !== header?.id || entries.length < cache.count
      || cache.count > 0 && entries[cache.count - 1] !== cache.last || generationOverride && cache.generation !== generationOverride) {
      cache = { metadata: newMetadata(), nodes: new Map(), entries: new Map(), count: 0,
        generation: generationOverride ?? randomBytes(32).toString("hex"), headerId: header?.id };
      // The manager already interpreted the file. Index the decoded tree even when its original format fell back to the SDK.
      if (header) appendEntry(cache.metadata, { ...header, version: CURRENT_SESSION_VERSION }, 0, 0, () => undefined, () => false);
    }
    const { nodes, metadata } = cache;
    for (let i = cache.count; i < entries.length; i++) {
      const entry = entries[i];
      const node = appendEntry(metadata, entry, 0, 0, (id: string) => nodes.get(id), (id: string) => nodes.has(id));
      if (node) nodes.set(entry.id, node);
      cache.entries.set(entry.id, entry);
    }
    cache.count = entries.length;
    cache.last = entries.at(-1);
    liveIndexes.set(manager, cache);
  }
  if (!cache) throw new Error("Could not read the live session history");
  const { metadata, nodes, entries } = cache;
  return {
    row: { generation: cache.generation, linear: metadata.linear, header_json: JSON.stringify(header ?? null),
      name: metadata.name, first_message_preview: metadata.firstMessage, message_count: metadata.messageCount, binding_entry_id: metadata.bindingId },
    get: (id?: string | null) => id ? nodes.get(id) : undefined,
    read: (node?: Node) => node ? entries.get(node.entry_id) : undefined,
  };
}

type LivePageArguments = Parameters<typeof sessionPageFromIndex>[2];

export function buildLiveSessionPage(manager: LiveManager, data: LivePageArguments, signal?: AbortSignal, generationOverride?: string) {
  const index = snapshot(manager, generationOverride);
  const leaf = index.get(data.leafId ?? manager.getLeafId());
  if (data.leafId && !leaf) return { missingAnchor: true };
  return sessionPageFromIndex(index, leaf, data, () => signal?.throwIfAborted(), index.read);
}

export function buildLiveSessionTimeline(manager: LiveManager, leafId: string | undefined, signal?: AbortSignal) {
  const index = snapshot(manager);
  const leaf = index.get(leafId ?? manager.getLeafId());
  if (leafId && !leaf) return { missingAnchor: true };
  return { timeline: timeline(index, leaf, () => signal?.throwIfAborted(), undefined), leafId: leaf?.entry_id ?? null };
}
