import { requireSSHSession, sshRouteError } from "@/lib/ssh/access";
import { changeSSHBinding, SSHBindingError, takeManualControl } from "@/lib/ssh/binding";
import { duplicateSSHSession } from "@/lib/ssh/session-manager";
import { assertSSHV2, seconds } from "@/lib/ssh/settings";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { sshErrorCode } from "@/lib/ssh/connection";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  try {
    const body = await parseJsonWithinLimit(request, 256 * 1024) as { action?: string; data?: string; cols?: number; rows?: number; timeout?: number };
    const session = requireSSHSession(request, (await context.params).id);
    const ok = () => Response.json({ ok: true });
    switch (body.action) {
      case "start": await session.connect(); break;
      case "resize": session.resize(body.cols ?? 100, body.rows ?? 30); return ok();
      case "input":
        if (typeof body.data !== "string") throw new TypeError("Expected terminal input");
        session.write(body.data);
        return ok();
      case "exec": {
        if (typeof body.data !== "string") throw new TypeError("Expected command");
        if (session.agentSessionId) throw new Error("Switch to manual control before running a command");
        const timeout = body.timeout === undefined ? undefined : seconds(body.timeout, 3600);
        return Response.json(await session.exec(body.data, { timeout, signal: request.signal }));
      }
      case "close":
        if (session.snapshot().busy || session.snapshot().transfers) throw new SSHBindingError("Stop the active operation first", "busy");
        session.close(); return ok();
      case "stop": await session.stopExecution(); break;
      case "clear": session.clearOutput(); return ok();
      case "manual": assertSSHV2(); takeManualControl(session); break;
      case "link":
        assertSSHV2();
        if (!session.ownerSessionId) throw new TypeError("Open a task first");
        changeSSHBinding(session, session.ownerSessionId);
        break;
      case "duplicate": {
        assertSSHV2();
        const added = await duplicateSSHSession(session);
        return Response.json({ snapshot: added.snapshot() });
      }
      default: throw new TypeError("Unsupported SSH action");
    }
    return Response.json({ snapshot: session.snapshot() });
  } catch (error) {
    if (error instanceof Response || error instanceof TypeError) return sshRouteError(error);
    return Response.json({ error: error instanceof Error ? error.message : String(error),
      code: error instanceof SSHBindingError ? error.code : sshErrorCode(error) }, { status: error instanceof SSHBindingError ? 409 : 502 });
  }
}
