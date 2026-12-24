import { NextResponse } from "next/server";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { isSessionVisibleInAgentRuntimeProfile, readAgentProfileStore } from "@/lib/agent-profile-store";
import { getBackgroundTaskManager } from "@/lib/background-tasks/manager";
import { isValidTaskSegment } from "@/lib/background-tasks/store";
import { isApiRequestOriginAllowed, shouldCheckApiRequestOrigin } from "@/lib/request-security";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; taskId: string }> },
) {
  if (shouldCheckApiRequestOrigin(request) && !isApiRequestOriginAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers });
  }

  const { id, taskId } = await params;
  if (!isValidTaskSegment(id) || !isValidTaskSegment(taskId)) {
    return NextResponse.json({ error: "Invalid identifier" }, { status: 400, headers });
  }
  const profile = getAgentRuntimeProfile();
  if (!isSessionVisibleInAgentRuntimeProfile(id, profile, readAgentProfileStore())) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404, headers });
  }

  const result = await getBackgroundTaskManager().dismissTask(id, taskId);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers });
  }
  return NextResponse.json(result, { headers });
}
