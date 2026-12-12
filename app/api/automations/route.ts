import { NextResponse } from "next/server";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { getAutomationStore } from "@/lib/automation-store";
import type { CreateAutomationInput } from "@/lib/automation-types";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 128 * 1_024;

function errorResponse(error: unknown): NextResponse {
  const message = error instanceof Error ? error.message : String(error);
  const status = /not found|does not exist/i.test(message) ? 404 : /too long|too large/i.test(message) ? 413 : 400;
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const sessionId = query.get("sessionId");
    const cwd = query.get("cwd");
    const automations = getAutomationStore().list().filter((automation) => {
      if (sessionId && (automation.target.type !== "session" || automation.target.sessionId !== sessionId)) return false;
      if (cwd && (automation.target.type !== "project" || automation.target.cwd.toLocaleLowerCase() !== cwd.toLocaleLowerCase())) return false;
      return true;
    });
    return NextResponse.json({ automations }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { getRpcSession } = await import("@/lib/rpc-manager");
    const { resolveSessionPath, invalidateSessionListCache } = await import("@/lib/session-reader");
    const { resolveSessionAgentRuntimeProfile } = await import("@/lib/agent-profile-store");
    const { getAgentRuntimeProfile } = await import("@/lib/agent-runtime-profile");
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const body = await parseJsonWithinLimit(request, MAX_BODY_BYTES) as CreateAutomationInput;
    if (!body || typeof body !== "object") throw new Error("Automation input is required.");
    const validateTargetSession = async (sessionId: string) => {
      const live = getRpcSession(sessionId);
      if (live?.isAlive()) {
        await resolveSessionAgentRuntimeProfile(sessionId, getAgentRuntimeProfile());
        return { live, filePath: live.sessionFile };
      }
      const filePath = await resolveSessionPath(sessionId);
      if (!filePath) throw new Error("Session not found.");
      await resolveSessionAgentRuntimeProfile(sessionId, getAgentRuntimeProfile());
      return { live: undefined, filePath };
    };
    let targetHandle: { live: ReturnType<typeof getRpcSession> | undefined; filePath: string | null } | undefined;
    if (body.target?.type === "session") {
      targetHandle = await validateTargetSession(body.target.sessionId);
    }
    const store = getAutomationStore();
    const { automation, created } = await store.createWithReceipt(body, request.headers.get("X-Piora-Submission-Id") ?? undefined);
    if (!created) return NextResponse.json({ automation }, { headers: { "Cache-Control": "no-store" } });
    if (automation.target.type === "session") {
      try {
        const handle = targetHandle ?? await validateTargetSession(automation.target.sessionId);
        const card = { automationId: automation.id, name: automation.name, rrule: automation.rrule };
        if (handle.live?.isAlive()) {
          handle.live.appendAutomationCard(card);
        } else if (handle.filePath) {
          SessionManager.open(handle.filePath).appendCustomMessageEntry("piora-automation", "", true, card);
          invalidateSessionListCache();
        } else {
          throw new Error("Session not found.");
        }
      } catch (error) {
        // Do not return an error while silently leaving a task behind. A retry
        // must be able to create exactly one task and one visible chat card.
        await store.remove(automation.id);
        throw error;
      }
    }
    return NextResponse.json({ automation }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
