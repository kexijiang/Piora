import { openSync, closeSync } from "node:fs";
import { parseJsonLine, readBytes, scanJsonLines, sessionFileStat } from "./session-index-file.mjs";
import { parseIndexedJson, pathIdentity, sameIndexedRevision, sameOpenRevision, scanSnapshot, withSessionIndex, withUnterminatedEntry } from "./session-index-db.mjs";

import { projectHistoryPayload } from "./history-payload.mjs";
import { userPreview } from "./session-index-records.mjs";

const MAX_CACHE_ENTRIES = 150_000;
const MAX_CACHED_FILES = 24;
const MAX_PAGE_LINES = 180;
// For the first view of a modest conversation the entire projected branch
// often fits in the same byte budget. Skip extra cursor reads in that case.
// Indexed files may have very large hidden attachments. Limit the raw read
// as well. A live manager already has its entries decoded in memory.
const FIT_BRANCH_LINES = 256;
const FIT_FILE_BYTES = 2 * 1024 * 1024;
const indexes = new Map();
let cachedEntries = 0;

function memoryIndex(fd, path, stat, identity, check, captureTail) {
  const prior = indexes.get(path);
  if (prior) {
    indexes.delete(path);
    cachedEntries -= prior.nodes.size;
  }
  let next = prior;
  let coldEntries, trailingEntry;
  if (!sameIndexedRevision(prior?.row, stat)) {
    const snapshot = scanSnapshot(fd, identity, stat, prior?.row, id => prior?.nodes.get(id), check, captureTail);
    if (!sameOpenRevision(fd, path, stat)) return null;
    const nodes = snapshot.append ? prior.nodes : new Map();
    const receipts = snapshot.append ? prior.receipts : new Set();
    for (const [id, node] of snapshot.pending) {
      nodes.set(id, node);
      if (node.client_prompt_id) receipts.add(node.client_prompt_id);
    }
    next = { row: snapshot.row, nodes, receipts };
    coldEntries = snapshot.coldEntries;
    trailingEntry = snapshot.trailingEntry;
  }
  if (next.nodes.size <= MAX_CACHE_ENTRIES) {
    indexes.set(path, next);
    cachedEntries += next.nodes.size;
    while (indexes.size > MAX_CACHED_FILES || cachedEntries > MAX_CACHE_ENTRIES) {
      const oldest = indexes.keys().next().value;
      cachedEntries -= indexes.get(oldest).nodes.size;
      indexes.delete(oldest);
    }
  }
  return { row: next.row, coldEntries, trailingEntry, get: id => next.nodes.get(id), hasReceipt: id => next.receipts.has(id),
    receiptIds: () => [...next.receipts] };
}

function latestVisible(index, leaf) {
  return leaf?.is_visible ? leaf : index.get(leaf?.prev_visible_entry_id);
}

function* reverseVisible(index, leaf, before, includeCompacted) {
  const minDepth = leaf?.side_boundary_depth ?? 0;
  const compaction = includeCompacted ? undefined : index.get(leaf?.compaction_entry_id);
  let current = before ? index.get(before.prev_visible_entry_id) : latestVisible(index, leaf);
  if (!compaction || !before || before.depth > compaction.depth) {
    while (current && current.depth > minDepth && (!compaction || current.depth > compaction.depth)) {
      yield current;
      current = index.get(current.prev_visible_entry_id);
    }
    if (!compaction || compaction.depth <= minDepth) return;
    current = index.get(compaction.prev_visible_entry_id);
  }
  const minRetainedDepth = Math.max(compaction.retained_depth, minDepth + 1);
  while (current && current.depth >= minRetainedDepth) {
    yield current;
    current = index.get(current.prev_visible_entry_id);
  }
  yield compaction;
}

function* turns(nodes, backwards, check) {
  let current = [];
  for (const node of nodes) {
    if ((current.length & 255) === 0) check();
    if (!backwards && node.is_turn_start && current.length) {
      yield current;
      current = [];
    }
    current.push(node);
    if (backwards && node.is_turn_start) {
      yield current;
      current = [];
    }
  }
  if (current.length) yield current;
}

function isOnBranch(index, leaf, node, check) {
  if (!leaf || !node || node.depth > leaf.depth || node.depth <= leaf.side_boundary_depth) return false;
  if (index.row.linear) return node.seq <= leaf.seq;
  for (let current = leaf; current && current.depth >= node.depth; current = index.get(current.parent_id)) {
    if (current.entry_id === node.entry_id) return true;
    if ((current.depth & 255) === 0) check();
  }
  return false;
}

function* newerNodes(index, leaf, anchor, includeCompacted, check, includeAnchor = false) {
  if (includeAnchor) yield anchor;
  if (includeCompacted && index.row.linear && index.linearNewer) {
    let start = anchor;
    while (start.seq < leaf.seq) {
      check();
      const batch = index.linearNewer(leaf, start, MAX_PAGE_LINES + 1);
      if (!batch.length) return;
      yield* batch;
      start = batch.at(-1);
    }
    return;
  }
  const newer = [];
  for (const node of reverseVisible(index, leaf, null, includeCompacted)) {
    check();
    if (node.entry_id === anchor.entry_id) break;
    newer.push(node);
  }
  yield* newer.reverse();
}

function modelNotices(index, leaf, nodes, check, compaction) {
  if (!nodes.length) return [];
  const included = new Set(nodes.map(node => node.entry_id));
  const minimum = nodes.reduce((depth, node) => Math.min(depth, node.depth), Infinity);
  const notices = [];
  for (let change = index.get(leaf?.latest_model_change_entry_id); change && change.depth >= minimum;
    change = index.get(index.get(change.parent_id)?.latest_model_change_entry_id)) {
    check();
    let anchor = index.get(change.prev_visible_entry_id);
    if (compaction && anchor?.entry_id === compaction.entry_id) {
      const retained = index.get(compaction.prev_visible_entry_id);
      if (retained?.depth >= compaction.retained_depth) anchor = retained;
    }
    if (included.has(anchor?.entry_id)) notices.push({
      id: change.entry_id, afterEntryId: anchor.entry_id,
      from: { provider: change.changed_from_provider, modelId: change.changed_from_model_id },
      to: { provider: change.model_provider, modelId: change.model_id },
    });
  }
  return notices.reverse();
}

function getEntry(fd, index, node) {
  if (!node) return null;
  const entry = index.coldEntries?.get(node.entry_id)?.entry ?? parseJsonLine(readBytes(fd, node.byte_offset, node.byte_length));
  if (entry?.id !== node.entry_id) throw Object.assign(new Error("Session offsets changed during read"), { code: "HISTORY_CHANGED" });
  if (entry.type === "message" && entry.message?.role === "hookMessage") {
    return { ...entry, message: { ...entry.message, role: "custom" } };
  }
  return entry;
}

function historyResult(index, leaf, nodes, check, readEntry, compaction, projected) {
  const binding = readEntry(index.get(index.row.binding_entry_id))?.data;
  const promptBinding = typeof binding?.prompt === "string" && Buffer.byteLength(JSON.stringify(binding.prompt)) > 4096
    ? { ...binding, prompt: null, promptDeferred: true } : binding;
  const { row } = index;
  return {
    name: row.name ?? undefined, leafId: leaf?.entry_id ?? null, header: parseIndexedJson(row.header_json),
    ...(!row.linear ? { branched: true } : {}),
    firstMessage: row.first_message_preview, messageCount: row.message_count,
    promptBinding,
    model: leaf?.model_provider && leaf.model_id ? { provider: leaf.model_provider, modelId: leaf.model_id } : null,
    thinkingLevel: leaf?.thinking_level ?? "off", modelChanges: modelNotices(index, leaf, nodes, check, compaction),
    followsDeletedPrompt: Boolean(index.get(nodes[0]?.prev_visible_entry_id)?.is_deleted_user),
    entries: projected ?? nodes.map(node => { check(); return readEntry(node); }),
  };
}

export function timeline(index, leaf, check, nodes) {
  if (!leaf) return [];
  const rows = nodes ?? (index.row.linear && index.linearTimeline
    ? index.linearTimeline(leaf, leaf.side_boundary_depth)
    : [...reverseVisible(index, leaf, null, true)].reverse());
  const result = [];
  for (const node of rows) {
    if ((result.length & 255) === 0) check();
    if (node.user_preview !== null) {
      result.push({ entryId: node.entry_id, preview: node.user_preview, timestamp: node.timestamp_ms ?? undefined });
    }
  }
  return result;
}

function selectPage(batches, data, readEntry, { turnLimit = data.turns, usedBytes = 0, usedLines = 0 } = {}) {
  const lineLimit = data.fitBranch ? FIT_BRANCH_LINES : MAX_PAGE_LINES;
  let cost = 0, count = 0, hasMore = false;
  const selected = [];
  const projected = [];
  for (const batch of batches) {
    const pageLines = usedLines + selected.length;
    if (count >= turnLimit || pageLines >= lineLimit) { hasMore = true; break; }
    if (data.deferPayloads) {
      const projectedTurn = [];
      let bytes = 0;
      for (const node of batch) {
        if (pageLines + projectedTurn.length >= lineLimit) break;
        const entry = projectHistoryPayload(readEntry(node), data);
        const size = Buffer.byteLength(JSON.stringify(entry)) + 64;
        if ((pageLines || projectedTurn.length) && usedBytes + cost + bytes + size > data.bytes) break;
        projectedTurn.push(entry);
        bytes += size;
      }
      if (projectedTurn.length < batch.length) {
        hasMore = true;
        if (pageLines) break;
      }
      selected.push(...batch.slice(0, projectedTurn.length));
      projected.push(...projectedTurn);
      cost += bytes;
      count++;
      if (hasMore) break;
    } else {
      const bytes = batch.reduce((sum, node) => {
        // Decoded live entries have no file offset. Size only the candidate
        // rows, so the compatibility view keeps its usual page budget.
        const entryBytes = node.byte_length || Buffer.byteLength(JSON.stringify(readEntry(node)));
        return sum + entryBytes + 32;
      }, 0);
      if (pageLines && (usedBytes + cost + bytes > data.bytes || pageLines + batch.length > MAX_PAGE_LINES)) {
        hasMore = true;
        break;
      }
      selected.push(...batch);
      cost += bytes;
      count++;
    }
  }
  return { selected, projected, cost, count, hasMore };
}

function pageAround(index, leaf, cursor, compaction, data, check, readEntry) {
  const includeCompacted = data.includeCompacted !== false;
  let start = cursor;
  // Compatibility pages include the entire focused turn even when it is
  // large. Bounded pages start at the anchor so it cannot be clipped out.
  if (!data.deferPayloads && !cursor.is_turn_start && (includeCompacted || cursor.entry_id !== compaction?.entry_id)) {
    for (const node of reverseVisible(index, leaf, cursor, includeCompacted)) {
      start = node;
      if (node.is_turn_start) break;
    }
  }
  const startsAtCompaction = !includeCompacted && start.entry_id === compaction?.entry_id;
  const turnLimit = start.prev_visible_entry_id && !startsAtCompaction ? Math.ceil(data.turns / 2) : data.turns;
  const forward = newerNodes(index, leaf, start, includeCompacted, check, true);
  const following = selectPage(turns(forward, false, check), data, readEntry, { turnLimit });
  const backward = startsAtCompaction ? [] : reverseVisible(index, leaf, start, includeCompacted);
  const preceding = selectPage(turns(backward, true, check), data, readEntry, {
    turnLimit: data.turns - following.count, usedBytes: following.cost, usedLines: following.selected.length,
  });
  return {
    selected: [...preceding.selected.reverse(), ...following.selected],
    projected: [...preceding.projected.reverse(), ...following.projected],
    hasOlder: preceding.hasMore, hasNewer: following.hasMore,
  };
}

function pageFromCursor(index, leaf, cursor, data, check, readEntry) {
  const includeCompacted = data.includeCompacted !== false;
  const forwards = Boolean(data.newer);
  const candidates = forwards ? newerNodes(index, leaf, cursor, includeCompacted, check)
    : reverseVisible(index, leaf, data.before ? cursor : null, includeCompacted);
  const { selected, projected, hasMore } = selectPage(turns(candidates, !forwards, check), data, readEntry);
  if (!forwards) {
    selected.reverse();
    projected.reverse();
  }
  const newest = selected.at(-1);
  const hasOlder = forwards ? Boolean(selected.length && cursor) : hasMore;
  const hasNewer = forwards ? hasMore : Boolean(newest && (includeCompacted ? newest.entry_id !== latestVisible(index, leaf)?.entry_id : data.before));
  return { selected, projected, hasOlder, hasNewer };
}

export function sessionPageFromIndex(index, leaf, data, check, readEntry) {
  const includeCompacted = data.includeCompacted !== false;
  const compaction = index.get(leaf?.compaction_entry_id);
  const anchorId = data.before ?? data.newer ?? data.around;
  const cursor = index.get(anchorId);
  if (data.generation && data.generation !== index.row.generation) return { stale: true };
  if (anchorId && (!cursor?.is_visible || !isOnBranch(index, leaf, cursor, check))) return { missingAnchor: true };
  if (!includeCompacted && cursor && compaction && compaction.depth > leaf.side_boundary_depth
    && (cursor.depth < compaction.retained_depth || (data.before && cursor.entry_id === compaction.entry_id))) {
    return { missingAnchor: true };
  }
  const bounded = Boolean(data.deferPayloads);
  const fitBranch = data.fitBranch && bounded && includeCompacted && !anchorId
    && leaf?.visible_count <= FIT_BRANCH_LINES && (index.row.file_size ?? 0) <= FIT_FILE_BYTES;
  const payloadOptions = { ...data, fitBranch, turns: fitBranch ? FIT_BRANCH_LINES : data.turns,
    revision: data.mediaRevision ?? index.row.generation };
  const { selected, projected, hasOlder, hasNewer } = data.around
    ? pageAround(index, leaf, cursor, compaction, payloadOptions, check, readEntry)
    : pageFromCursor(index, leaf, cursor, payloadOptions, check, readEntry);
  const oldest = selected[0];
  const newest = selected.at(-1);
  const previous = index.get(oldest?.prev_visible_entry_id);
  const pageTimeline = data.timeline === "none" ? undefined
    : timeline(index, leaf, check, data.timeline === "page" ? selected : undefined);
  let timelineComplete = data.timeline === "all" || data.timeline === "page" && !hasOlder && !hasNewer;
  if (bounded && pageTimeline) {
    let bytes = 2;
    let start = pageTimeline.length;
    while (start > 0) {
      bytes += Buffer.byteLength(JSON.stringify(pageTimeline[start - 1])) + Number(start !== pageTimeline.length);
      if (bytes > 12 * 1024) break;
      start--;
    }
    if (start > 0) {
      pageTimeline.splice(0, start);
      timelineComplete = false;
    }
  }
  const entries = bounded ? projected : data.deferMedia ? selected.map(node => projectHistoryPayload(readEntry(node), payloadOptions)) : undefined;
  return {
    ...historyResult(index, leaf, selected, check, readEntry, includeCompacted ? undefined : compaction, entries),
    timeline: pageTimeline, timelineComplete,
    generation: index.row.generation,
    before: hasOlder ? oldest?.entry_id ?? null : null,
    after: hasNewer ? newest?.entry_id ?? null : null,
    hasOlder, hasNewer, leadingAssistantEntryId: previous?.role === "assistant" ? previous.entry_id : undefined,
    totalVisibleCount: leaf?.visible_count ?? 0,
    contextVersion: index.row.generation + ":" + (compaction?.entry_id ?? ""),
    contextUsageSeed: leaf ? { tokens: leaf.usage_tokens ?? leaf.context_tokens, source: leaf.usage_tokens == null ? "estimate" : "usage" } : null,
  };
}

function getStats(index, path) {
  const { known, unknown, tokens, ...totals } = parseIndexedJson(index.row.stats_json);
  return { stats: { ...totals, sessionId: index.row.session_id, sessionFile: path, sessionName: index.row.name ?? undefined, scope: "session",
    costStatus: known ? unknown ? "partial" : "known" : "unknown",
    tokens: { ...tokens, total: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite } } };
}

function projectHistory(fd, index, operation, data, check) {
  if (!index.row.session_id || index.row.unsupported) {
    if (operation !== "sessionPayload" && operation !== "sessionMedia") return { unsupported: true };
    let found = null;
    const scan = scanJsonLines(fd, 0, index.row.file_size, entry => { if (entry.type !== "session" && entry.id === data.entryId) found = entry; }, check);
    if (scan.trailingEntry?.type !== "session" && scan.trailingEntry?.id === data.entryId) found = scan.trailingEntry;
    return { entry: found };
  }
  const leaf = index.get(data.leafId ?? index.row.leaf_entry_id);
  const readEntry = node => getEntry(fd, index, node);
  if (data.leafId && !leaf && (operation === "sessionPage" || operation === "prefetchPage" || operation === "sessionTimeline" || operation === "sessionTranscript")) {
    return { missingAnchor: true };
  }
  switch (operation) {
    case "sessionActivityPreview": {
      if (data.leafId && !leaf) return { stale: true };
      let remainingNodes = 32;
      let remainingBytes = 256 * 1024;
      for (const node of reverseVisible(index, leaf, null, false)) {
        check();
        if (remainingNodes-- === 0) break;
        if (node.role !== "user" && node.role !== "assistant") continue;
        remainingBytes -= node.byte_length;
        if (remainingBytes < 0) break;
        const message = readEntry(node)?.message;
        if (message?.stopReason === "error" || message?.stopReason === "aborted") continue;
        const text = userPreview(message, 120).replace(/\s+/g, " ").trim().toWellFormed();
        if (text) return { text };
      }
      return { text: "" };
    }
    case "sessionPage":
    case "prefetchPage":
      return sessionPageFromIndex(index, leaf, data, check, readEntry);
    case "sessionTranscript": {
      const nodes = [];
      for (const node of reverseVisible(index, leaf, null, data.includeCompacted !== false)) { check(); nodes.push(node); }
      return { ...historyResult(index, leaf, nodes.reverse(), check, readEntry,
        data.includeCompacted === false ? index.get(leaf?.compaction_entry_id) : undefined),
        persistedPromptIds: data.receipts ? index.receiptIds() : undefined };
    }
    case "sessionTimeline":
      return { timeline: timeline(index, leaf, check), leafId: leaf?.entry_id ?? null };
    case "sessionReceipts": {
      const needed = new Set(data.anchors ?? []);
      const included = [];
      if (needed.size) {
        for (const node of reverseVisible(index, leaf, null, data.includeCompacted === true)) {
          if (!node.is_deleted_user && needed.delete(node.entry_id)) included.push(node.entry_id);
          if (!needed.size) break;
          check();
        }
      }
      return { ids: data.ids.filter(id => index.hasReceipt(id)), activeAnchorIds: included };
    }
    case "sessionEntry":
    case "sessionPayload":
    case "sessionMedia":
      return { entry: getEntry(fd, index, index.get(data.entryId)) };
    case "sessionPromptBinding":
      return { binding: getEntry(fd, index, index.get(index.row.binding_entry_id))?.data ?? null };
    case "sessionStats":
      return getStats(index, data.path);
    default:
      throw new Error("Unknown local history read");
  }
}

export function readHistory(operation, data, check, onDurable = undefined) {
  const fd = openSync(data.path, "r");
  try {
    const stat = sessionFileStat(fd);
    const identity = pathIdentity(data.path, data.index?.sessionsRoot);
    const activityPreview = operation === "sessionActivityPreview";
    const captureTail = activityPreview || ((operation === "sessionPage" || operation === "prefetchPage") && !(data.before || data.newer || data.around || data.leafId));
    const project = index => index ? projectHistory(fd, withUnterminatedEntry(fd, index, check), operation, data, check) : { stale: true };
    const memory = () => project(memoryIndex(fd, data.path, stat, identity, check, captureTail));
    const waitForWriter = operation === "prefetchPage" || operation === "sessionStats" || operation === "sessionTranscript";
    const result = withSessionIndex(data.index, db => {
      const index = db.ensureIndexed(fd, data.path, stat, identity, check, {
        captureTail, waitForWriter, deferColdWrite: operation === "sessionPage" || activityPreview, onDurable,
      });
      try { return project(index); }
      catch (error) {
        if (error.code !== "HISTORY_CHANGED" || !index || !sameOpenRevision(fd, data.path, stat)) throw error;
        index.release?.();
        if (!index.uncommitted) db.invalidateSession(index.row);
        return memory();
      } finally { index?.release?.(); }
    }, memory);
    return sameOpenRevision(fd, data.path, stat) ? result : { stale: true };
  } catch (error) {
    if (error.code === "HISTORY_CHANGED") return { stale: true };
    throw error;
  } finally {
    closeSync(fd);
  }
}
