import { NextResponse } from "next/server";
import { Readable } from "node:stream";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { isSessionVisibleInAgentRuntimeProfile, readAgentProfileStore } from "@/lib/agent-profile-store";
import { getBackgroundTaskManager } from "@/lib/background-tasks/manager";
import {
  isValidTaskSegment,
  readTaskLogSlice,
  readTaskRecord,
  resolveReadableTaskLogPath,
  selectRedirectedLog,
} from "@/lib/background-tasks/store";
import { openRegularFileNoFollow } from "@/lib/bash-output";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; taskId: string }> },
) {
  const { id, taskId } = await params;
  if (!isValidTaskSegment(id) || !isValidTaskSegment(taskId)) {
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400, headers });
  }
  const profile = getAgentRuntimeProfile();
  if (!isSessionVisibleInAgentRuntimeProfile(id, profile, readAgentProfileStore())) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404, headers });
  }

  await getBackgroundTaskManager().ensureRehydrated();
  let record = readTaskRecord(id, taskId);
  if (!record) {
    return NextResponse.json({ error: "Background task not found" }, { status: 404, headers });
  }

  const query = new URL(request.url).searchParams;
  const redirect = query.get("redirect");
  if (redirect !== null) {
    record = selectRedirectedLog(record, redirect);
    if (!record) return NextResponse.json({ error: "Log file unavailable" }, { status: 404, headers });
  }
  const download = query.get("download") === "1";

  try {
    if (download) {
      const logPath = await resolveReadableTaskLogPath(record);
      if (!logPath) {
        return NextResponse.json({ error: "Log file unavailable" }, { status: 404, headers });
      }
      const { handle } = await openRegularFileNoFollow(logPath);
      const stream = Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>;
      return new Response(stream, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="background-task-${taskId}.log"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const offsetRaw = query.get("offset");
    const maxBytesRaw = query.get("maxBytes");
    const full = query.get("full") === "1";
    const offset = offsetRaw !== null ? Number(offsetRaw) : undefined;
    const maxBytes = maxBytesRaw !== null ? Number(maxBytesRaw) : undefined;
    if (
      (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
      || (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1))
    ) {
      return NextResponse.json({ error: "Invalid offset or maxBytes" }, { status: 400, headers });
    }

    const slice = await readTaskLogSlice(record, { offset, maxBytes, full });
    return NextResponse.json(slice, { headers });
  } catch {
    return NextResponse.json({ error: "Log output unavailable" }, { status: 404, headers });
  }
}
