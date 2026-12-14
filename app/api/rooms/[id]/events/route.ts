import { getRoomTask, listRoomArtifacts, listRoomAudit, listRoomMessages, listRoomTasks, subscribeRoomEvents } from "@/lib/room-store";
import { listRoomSubmissions } from "@/lib/room-submissions";
import { getRoomMemory } from "@/lib/rooms/memory";
import { roomMessagePagesAfter } from "@/lib/rooms/messages";
import { getRoomReactionSnapshot } from "@/lib/rooms/reactions";
import { projectRoomTaskRun } from "@/lib/task-run";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { subscribeRoomActivity } from "@/lib/room-activity-stream";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const url = new URL(request.url);
    const room = requireRoomMemberBySession(id, url.searchParams.get("sessionId")).room;
    const cursor = Number(request.headers.get("last-event-id") ?? url.searchParams.get("afterSeq"));
    const afterSeq = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
    let cleanup = () => {};
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        let unsubscribe = () => {};
        let stopActivity = () => {};
        // Cleanup can run before interval creation, including an already aborted request.
        // eslint-disable-next-line prefer-const
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          stopActivity();
          request.signal.removeEventListener("abort", cleanup);
          try { controller.close(); } catch { /* already closed */ }
        };
        request.signal.addEventListener("abort", cleanup, { once: true });
        if (request.signal.aborted) { cleanup(); return; }
        const send = (data: unknown, eventId?: number) => {
          if (closed) return;
          const prefix = eventId && eventId > 0 ? `id: ${eventId}\n` : "";
          try { controller.enqueue(encoder.encode(`${prefix}data: ${JSON.stringify(data)}\n\n`)); } catch { cleanup(); }
        };
        const taskRunFor = (taskId: string) => projectRoomTaskRun(getRoomTask(id, taskId), listRoomArtifacts(id));
        unsubscribe = subscribeRoomEvents(id, (event) => {
          if (event.type === "message") send(event, event.message.seq);
          else if (event.type === "task") send({ ...event, taskRun: projectRoomTaskRun(event.task, listRoomArtifacts(id)) });
          else if (event.type === "artifact" && event.artifact.taskId) send({ ...event, taskRun: taskRunFor(event.artifact.taskId) });
          else send(event);
        });
        const tasks = listRoomTasks(id);
        const artifacts = listRoomArtifacts(id);
        const memory = getRoomMemory(id);
        const reactions = getRoomReactionSnapshot(id);
        const submissions = listRoomSubmissions(id);
        if (afterSeq > 0) {
          const state = { room, tasks, taskRuns: tasks.map((task) => projectRoomTaskRun(task, artifacts)), artifacts, audit: listRoomAudit(id), memory, ...reactions, submissions };
          let firstPage = true;
          for (const messages of roomMessagePagesAfter(id, afterSeq)) {
            send({ type: "catchup", messages, ...(firstPage ? state : {}) }, messages.at(-1)?.seq);
            firstPage = false;
            if (closed) return;
          }
          if (firstPage) send({ type: "catchup", messages: [], ...state }, afterSeq);
        } else {
          const initialMessages = listRoomMessages(id);
          const lastSeq = initialMessages.at(-1)?.seq;
          send({
            type: "snapshot",
            room,
            messages: initialMessages,
            tasks,
            taskRuns: tasks.map((task) => projectRoomTaskRun(task, artifacts)),
            artifacts,
            audit: listRoomAudit(id),
            memory,
            ...reactions,
            submissions,
          }, lastSeq);
        }
        if (closed) return;
        stopActivity = subscribeRoomActivity(id, (activities) => send({ type: "activity", activities }), (requests) => send({ type: "ui_requests", requests }));
        if (closed) { stopActivity(); return; }
        heartbeat = setInterval(() => {
          if (!closed) {
            try { controller.enqueue(encoder.encode(":\n\n")); } catch { cleanup(); }
          }
        }, 30_000);
      },
      cancel() { cleanup(); },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", Connection: "keep-alive" } });
  } catch (error) {
    return Response.json({ error: String(error) }, { status: 404 });
  }
}
