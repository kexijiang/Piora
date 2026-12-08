import { NextResponse } from "next/server";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { ModelRequestCwdError, resolveModelRequestCwd } from "@/lib/model-runtime-context";
import { readColdCommandsForCwd } from "@/lib/rpc/cold-commands";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent/commands?cwd=...
 *
 * Read-only slash-command discovery for pre-session surfaces (such as the
 * new-session launcher). Validates `cwd` through the same allowed-root gate as
 * `/api/models` and never creates a session file or spawns MCP servers.
 */
export async function GET(req: Request) {
  const requestUrl = new URL(req.url);
  let cwd: string;
  try {
    cwd = await resolveModelRequestCwd(requestUrl.searchParams.get("cwd"));
  } catch (error) {
    if (error instanceof ModelRequestCwdError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    throw error;
  }

  try {
    const runtimeProfile = getAgentRuntimeProfile();
    const result = await readColdCommandsForCwd(cwd, runtimeProfile);
    return NextResponse.json(
      { success: true, data: result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
