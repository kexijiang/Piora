import { NextResponse } from "next/server";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { isSessionVisibleInAgentRuntimeProfile, readAgentProfileStore } from "@/lib/agent-profile-store";
import { getBackgroundTaskManager } from "@/lib/background-tasks/manager";
import { isValidTaskSegment } from "@/lib/background-tasks/store";
import { InvalidJsonBodyError, JsonBodyTooLargeError, parseJsonWithinLimit } from "@/lib/bounded-json";
import { isApiRequestOriginAllowed, shouldCheckApiRequestOrigin } from "@/lib/request-security";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(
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

  let force = false;
  const contentLength = request.headers.get("content-length");
  const contentType = request.headers.get("content-type");
  if (contentType?.includes("application/json") && contentLength !== "0") {
    try {
      const body = await parseJsonWithinLimit(request, 1_024) as { force?: unknown } | null;
      if (body && typeof body === "object" && "force" in body) {
        if (typeof body.force !== "boolean") {
          return NextResponse.json({ error: "Invalid force flag" }, { status: 400, headers });
        }
        force = body.force;
      }
    } catch (error) {
      if (error instanceof JsonBodyTooLargeError) {
        return NextResponse.json({ error: error.message }, { status: 413, headers });
      }
      if (error instanceof InvalidJsonBodyError) {
        return NextResponse.json({ error: error.message }, { status: 400, headers });
      }
      return NextResponse.json({ error: "Invalid request body" }, { status: 400, headers });
    }
  }

  const result = await getBackgroundTaskManager().stopTask(id, taskId, { force });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers });
  }
  return NextResponse.json(result, { headers });
}
