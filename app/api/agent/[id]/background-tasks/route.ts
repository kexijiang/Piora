import { NextResponse } from "next/server";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { isSessionVisibleInAgentRuntimeProfile, readAgentProfileStore } from "@/lib/agent-profile-store";
import { getBackgroundTaskManager } from "@/lib/background-tasks/manager";
import { isValidTaskSegment } from "@/lib/background-tasks/store";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isValidTaskSegment(id)) {
    return NextResponse.json({ error: "Invalid session id" }, { status: 400, headers });
  }
  const profile = getAgentRuntimeProfile();
  const profileStore = readAgentProfileStore();
  if (!isSessionVisibleInAgentRuntimeProfile(id, profile, profileStore)) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404, headers });
  }

  const query = new URL(request.url).searchParams;
  const scope = query.get("scope") === "all" ? "all" : "session";
  const manager = getBackgroundTaskManager();
  const tasks = scope === "all"
    ? (await manager.listAllVisibleTasks()).filter((task) =>
      isSessionVisibleInAgentRuntimeProfile(task.sessionId, profile, profileStore))
    : await manager.listSessionTasks(id);

  const runningCount = tasks.filter((task) => task.status === "running").length;
  return NextResponse.json({ tasks, runningCount }, { headers });
}
