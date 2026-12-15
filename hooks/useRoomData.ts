"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  CollaborationRoom,
  RoomArtifact,
  RoomAuditEntry,
  RoomMessage,
  RoomMessageReactions,
  RoomPresence,
  RoomReactionsMap,
  RoomSharedMemory,
  RoomSubmission,
  RoomTask,
} from "@/lib/room-types";
import type { RoomUiRequest } from "@/lib/room-ui";
import type { RoomActivity } from "@/lib/room-activity";
import type { TeamRunState } from "@/lib/team-types";
import { mergeRoomActivities } from "@/lib/room-conversation";

export const roomActor = (room: CollaborationRoom) => room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId)?.binding.sessionId ?? room.members[0]?.binding.sessionId ?? "";
export const mergeRoomMessages = (current: RoomMessage[], incoming: RoomMessage[]) => [...new Map([...current, ...incoming].map((message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq);

export function mergeRoomSubmissions(current: RoomSubmission[], incoming: RoomSubmission[]): RoomSubmission[] {
  const receipts = new Map(current.map((receipt) => [receipt.clientPromptId, receipt]));
  for (const receipt of incoming) {
    const previous = receipts.get(receipt.clientPromptId);
    if (!previous || receipt.updatedAt > previous.updatedAt) receipts.set(receipt.clientPromptId, receipt);
  }
  return [...receipts.values()];
}

const EMPTY_MEMORY: RoomSharedMemory = {
  schemaVersion: 1,
  rollingSummary: "",
  summarizedThroughSeq: 0,
  facts: [],
  updatedAt: 0,
};

interface ReactionState {
  reactions: RoomReactionsMap;
  snapshotRevision: number;
  messageRevisions: Record<string, number>;
}

const EMPTY_REACTIONS: ReactionState = { reactions: {}, snapshotRevision: -1, messageRevisions: {} };

/** Connected SSE only runs a gentle 60s safety reconcile; disconnected fallback polls every 10s. */
const CONNECTED_RECONCILE_INTERVAL_MS = 60_000;
const DISCONNECTED_POLL_INTERVAL_MS = 10_000;

export function useRoomData(initialRoom: CollaborationRoom, onRoomChange?: (room: CollaborationRoom) => void) {
  const [uiRequests, setUiRequests] = useState<RoomUiRequest[]>([]);
  const [room, setRoom] = useState(initialRoom);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [tasks, setTasks] = useState<RoomTask[]>([]);
  const [runs, setRuns] = useState<TeamRunState[]>([]);
  const [artifacts, setArtifacts] = useState<RoomArtifact[]>([]);
  const [recentAudit, setRecentAudit] = useState<RoomAuditEntry[]>();
  const [activities, setActivities] = useState<RoomActivity[]>([]);
  const [submissions, setSubmissions] = useState<RoomSubmission[]>([]);
  const [memory, setMemoryState] = useState<RoomSharedMemory>(EMPTY_MEMORY);
  const [reactionState, setReactionState] = useState<ReactionState>(EMPTY_REACTIONS);
  const [checkingSubmissions, setCheckingSubmissions] = useState(true);
  const [presence, setPresence] = useState<Map<string, RoomPresence>>(new Map());
  const [connection, setConnection] = useState("connecting");
  const callbackRef = useRef(onRoomChange);
  useLayoutEffect(() => {
    callbackRef.current = onRoomChange;
    return () => { callbackRef.current = undefined; };
  }, [onRoomChange]);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const connectionRef = useRef("connecting");
  const lastSeqRef = useRef(0);
  const epochRef = useRef(0);
  const acceptRoom = useCallback((next: CollaborationRoom) => { setRoom(next); callbackRef.current?.(next); }, []);
  const setMemory = useCallback((next: RoomSharedMemory) => {
    setMemoryState(previous => next.updatedAt >= previous.updatedAt ? next : previous);
  }, []);
  const acceptReactionSnapshot = useCallback((reactions: RoomReactionsMap, revision: number) => {
    setReactionState(previous => {
      if (revision < previous.snapshotRevision) return previous;
      const next = { ...reactions };
      const messageRevisions: Record<string, number> = {};
      for (const [id, version] of Object.entries(previous.messageRevisions)) {
        if (version <= revision) continue;
        messageRevisions[id] = version;
        if (Object.hasOwn(previous.reactions, id)) next[id] = previous.reactions[id]!;
        else delete next[id];
      }
      return { reactions: next, snapshotRevision: revision, messageRevisions };
    });
  }, []);
  const acceptReaction = useCallback((messageId: string, reactions: RoomMessageReactions, revision: number) => {
    setReactionState(previous => {
      if (!Number.isSafeInteger(revision) || revision <= Math.max(previous.snapshotRevision, previous.messageRevisions[messageId] ?? -1)) return previous;
      const next = { ...previous.reactions };
      if (Object.keys(reactions).length) next[messageId] = reactions;
      else delete next[messageId];
      return { ...previous, reactions: next, messageRevisions: { ...previous.messageRevisions, [messageId]: revision } };
    });
  }, []);
  const acceptRun = useCallback((next: TeamRunState) => setRuns((current) => {
    if (current.some((run) => run.id === next.id && run.revision > next.revision)) return current;
    return [next, ...current.filter((run) => run.id !== next.id)].sort((a, b) => b.updatedAt - a.updatedAt);
  }), []);
  const id = initialRoom.id;
  const actor = roomActor(initialRoom);

  useEffect(() => {
    const epoch = ++epochRef.current;
    let disposed = false;
    const current = () => !disposed && epochRef.current === epoch;
    lastSeqRef.current = 0;
    connectionRef.current = "connecting";
    setUiRequests([]); setRoom(initialRoom); setMessages([]); setTasks([]); setRuns([]); setArtifacts([]); setActivities([]); setSubmissions([]); setMemoryState(EMPTY_MEMORY); setReactionState(EMPTY_REACTIONS); setPresence(new Map()); setConnection("connecting");
    setCheckingSubmissions(true);
    setRecentAudit(undefined);
    const base = `/api/rooms/${encodeURIComponent(id)}`;
    const query = `sessionId=${encodeURIComponent(actor)}`;

    // The room stream and reconciliation can overlap. A late snapshot must not
    // undo a live settings change or show the same entry twice.
    const applyAudit = (incoming: RoomAuditEntry[]) => {
      setRecentAudit(previous => {
        const entries = new Map(previous?.map(entry => [entry.id, entry]));
        for (const entry of incoming) {
          if (entry.roomId === id) entries.set(entry.id, entry);
        }
        return [...entries.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-6);
      });
    };

    const applyMessages = (incoming: RoomMessage[]) => {
      if (!incoming.length) return;
      const maxSeq = incoming.reduce((best, item) => Math.max(best, item.seq), lastSeqRef.current);
      if (maxSeq > lastSeqRef.current) lastSeqRef.current = maxSeq;
      setMessages((previous) => mergeRoomMessages(previous, incoming));
    };

    const refreshRuns = async () => {
      try {
        const response = await fetch(`${base}/runs?${query}`, { cache: "no-store" });
        if (!response.ok) return;
        const team = await response.json();
        if (!current() || !team?.runs) return;
        setRuns((previous) => {
          const byId = new Map(previous.map((run) => [run.id, run]));
          for (const run of team.runs as TeamRunState[]) if ((byId.get(run.id)?.revision ?? -1) <= run.revision) byId.set(run.id, run);
          return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
        });
      } catch { /* Non-fatal; retried on reconnect. */ }
    };

    const refresh = async (incremental = true) => {
      const afterParam = incremental && lastSeqRef.current > 0 ? `&afterSeq=${lastSeqRef.current}` : "";
      const [snapshotResult, messagesResult] = await Promise.allSettled([
        fetch(`${base}?${query}${afterParam}`, { cache: "no-store" }).then(async (response) => response.ok ? response.json() : undefined),
        fetch(`${base}/messages?${query}${afterParam}`, { cache: "no-store" }).then(async (response) => response.ok ? response.json() : undefined),
        refreshRuns(),
      ]);
      if (!current()) return;
      const snapshot = snapshotResult.status === "fulfilled" ? snapshotResult.value : undefined;
      const deliveries = messagesResult.status === "fulfilled" ? messagesResult.value : undefined;
      if (snapshot?.uiRequests) setUiRequests(snapshot.uiRequests);
      if (snapshot?.room) acceptRoom(snapshot.room);
      if (snapshot?.messages) applyMessages(snapshot.messages);
      if (snapshot?.tasks) setTasks(snapshot.tasks);
      if (snapshot?.artifacts) setArtifacts(snapshot.artifacts);
      if (Array.isArray(snapshot?.audit)) applyAudit(snapshot.audit);
      if (snapshot?.memory) setMemory(snapshot.memory);
      if (snapshot?.reactions) acceptReactionSnapshot(snapshot.reactions, snapshot.reactionRevision ?? 0);
      if (deliveries?.messages) applyMessages(deliveries.messages);
      if (deliveries?.submissions) setSubmissions((previous) => mergeRoomSubmissions(previous, deliveries.submissions));
      setCheckingSubmissions(false);
    };
    refreshRef.current = () => refresh(true);

    const source = new EventSource(`${base}/events?${query}`);
    let hadOpen = false;
    source.onopen = () => {
      if (!current()) return;
      connectionRef.current = "connected";
      setConnection("connected");
      if (hadOpen) void refreshRuns();
      hadOpen = true;
    };
    source.onerror = () => {
      if (!current()) return;
      connectionRef.current = "reconnecting";
      setConnection("reconnecting");
    };
    source.onmessage = (event) => {
      if (!current()) return;
      try {
        const data = JSON.parse(event.data);
        if (data.room) acceptRoom(data.room);
        if (data.type === "snapshot" || data.type === "catchup") {
          if (Array.isArray(data.messages)) applyMessages(data.messages);
          if (data.tasks) setTasks(data.tasks);
          if (data.artifacts) setArtifacts(data.artifacts);
          if (Array.isArray(data.audit)) applyAudit(data.audit);
          if (data.memory) setMemory(data.memory);
          if (data.reactions) acceptReactionSnapshot(data.reactions, data.reactionRevision ?? 0);
          if (Array.isArray(data.submissions)) {
            setSubmissions((previous) => mergeRoomSubmissions(previous, data.submissions));
            setCheckingSubmissions(false);
          }
        } else if (data.type === "message" && data.message) applyMessages([data.message]);
        else if (data.type === "audit" && data.audit) applyAudit([data.audit]);
        else if (data.type === "memory" && data.memory) setMemory(data.memory);
        else if (data.type === "reaction" && data.messageId) {
          acceptReaction(data.messageId, data.reactions ?? {}, data.reactionRevision);
        } else if (data.type === "submission" && data.submission) {
          setSubmissions((previous) => mergeRoomSubmissions(previous, [data.submission]));
        } else if (data.type === "ui_requests") setUiRequests(data.requests ?? []);
        else if (data.type === "activity") setActivities((previous) => mergeRoomActivities(previous, data.activities ?? []));
        else if (data.type === "presence" && data.presence) setPresence((previous) => {
          const next = new Map(previous);
          if (data.presence.status === "processing") next.set(data.presence.sessionId, data.presence); else next.delete(data.presence.sessionId);
          return next;
        });
        else if (data.type === "task" && data.task) setTasks((previous) => [...previous.filter((task) => task.id !== data.task.id), data.task]);
        else if (data.type === "artifact" && data.artifact) setArtifacts((previous) => [...previous.filter((artifact) => artifact.id !== data.artifact.id), data.artifact]);
      } catch { /* Reconciliation restores malformed or missed frames. */ }
    };

    // Hydrate runs immediately (SSE stream handles room snapshot + live events).
    void refreshRuns();
    // Safety-net scheduler: 60s when SSE is healthy, 10s fallback only while disconnected.
    let timer: number | undefined;
    const scheduleSafetyNet = () => {
      const delay = connectionRef.current === "connected" ? CONNECTED_RECONCILE_INTERVAL_MS : DISCONNECTED_POLL_INTERVAL_MS;
      timer = window.setTimeout(() => {
        if (!current()) return;
        if (document.visibilityState === "visible") {
          void refresh(true).finally(() => {
            if (current()) scheduleSafetyNet();
          });
        } else {
          scheduleSafetyNet();
        }
      }, delay);
    };
    scheduleSafetyNet();

    const onVisibleOrOnline = () => {
      if (document.visibilityState === "visible") void refresh(true);
    };
    document.addEventListener("visibilitychange", onVisibleOrOnline);
    window.addEventListener("online", onVisibleOrOnline);
    return () => {
      disposed = true;
      source.close();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibleOrOnline);
      window.removeEventListener("online", onVisibleOrOnline);
    };
    // Room identity owns this connection; newer room snapshots are accepted separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, actor, acceptRoom]);

  const activeRunId = runs.find((run) => !["completed", "failed", "cancelled"].includes(run.phase))?.id;
  useEffect(() => {
    if (!activeRunId) return;
    let disposed = false;
    const epoch = epochRef.current;
    const base = `/api/rooms/${encodeURIComponent(id)}/runs/${encodeURIComponent(activeRunId)}`;
    const query = `sessionId=${encodeURIComponent(actor)}`;
    const source = new EventSource(`${base}/events?${query}`);
    const refreshRun = () => void fetch(`${base}?${query}`, { cache: "no-store" }).then((response) => response.ok ? response.json() : undefined).then((data) => {
      if (!disposed && epochRef.current === epoch && data?.run) acceptRun(data.run);
    }).catch(() => {});
    source.addEventListener("snapshot", (event) => {
      if (disposed || epochRef.current !== epoch) return;
      try { const data = JSON.parse((event as MessageEvent).data); if (data.run) acceptRun(data.run); } catch { /* Reconnect uses a fresh snapshot. */ }
    });
    source.addEventListener("team.event", refreshRun); source.onerror = refreshRun;
    return () => { disposed = true; source.close(); };
  }, [id, actor, activeRunId, acceptRun]);

  return {
    uiRequests, room, messages, setMessages, tasks, runs, artifacts, recentAudit, activities, submissions, setSubmissions,
    memory, setMemory, reactions: reactionState.reactions, acceptReaction, checkingSubmissions, presence, connection, acceptRoom, acceptRun,
    refresh: useCallback(() => refreshRef.current(), []),
  };
}
