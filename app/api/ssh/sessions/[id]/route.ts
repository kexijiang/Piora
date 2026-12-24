import { closeSSHSession } from "@/lib/ssh/session-manager";
import { isApiRequestAllowed, hasJsonContentType } from "@/lib/request-security";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { changeSSHBinding, SSHBindingError, takeManualControl } from "@/lib/ssh/binding";
import { requireSSHSession, sshRouteError } from "@/lib/ssh/access";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    const session = requireSSHSession(request, (await context.params).id);
    return Response.json({ snapshot: session.snapshot() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return sshRouteError(error); }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const session = requireSSHSession(request, (await context.params).id);
    const snapshot = session.snapshot();
    if (snapshot.busy || snapshot.transfers) return Response.json({ error: "Stop the active SSH operation first", code: "busy" }, { status: 409 });
    closeSSHSession(session.id);
    return Response.json({ ok: true });
  } catch (error) { return sshRouteError(error); }
}

export async function PATCH(request: Request, context: Context) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  try {
    const body = await parseJsonWithinLimit(request, 4096) as { mode?: string; agentSessionId?: string };
    const session = requireSSHSession(request, (await context.params).id);
    const requester = new URL(request.url).searchParams.get("scope");
    if (!requester || requester === "manual" || body.agentSessionId !== requester) {
      throw new SSHBindingError("SSH belongs to another task", "alreadyBound");
    }
    if (body.mode === "agent-controlled") changeSSHBinding(session, requester);
    else if (body.mode === "independent") takeManualControl(session);
    else throw new TypeError("mode and agentSessionId are required");
    return Response.json({ snapshot: session.snapshot() });
  } catch (error) {
    if (error instanceof SSHBindingError) return Response.json({ error: error.message, code: error.code }, { status: 409 });
    return sshRouteError(error);
  }
}
