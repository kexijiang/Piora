import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { requireSSHSession, sshRouteError } from "@/lib/ssh/access";
import { operationsFor } from "@/lib/ssh/operations";
import { observeSSHJob } from "@/lib/ssh/jobs";
import { assertSSHV2 } from "@/lib/ssh/settings";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request, context: Context) {
  try {
    const session = requireSSHSession(request, (await context.params).id);
    assertSSHV2();
    const operations = operationsFor(session);
    const query = new URL(request.url).searchParams;
    if (query.has("log")) return new Response(operations.exportLog(), {
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=ssh-session.log" },
    });
    if (query.has("job")) return Response.json(observeSSHJob(session, query.get("job")), { headers });
    return Response.json(operations.snapshot(), { headers });
  } catch (error) { return sshRouteError(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
    if (!hasJsonContentType(request)) return Response.json({ error: "Expected JSON" }, { status: 415 });
    const body = await parseJsonWithinLimit(request, 400 * 1024) as Record<string, unknown>;
    const { id } = await context.params;
    const session = requireSSHSession(request, id);
    assertSSHV2();
    const operations = operationsFor(session);
    await operations.run(body);
    requireSSHSession(request, id);
    return Response.json(operations.snapshot(), { headers });
  } catch (error) { return sshRouteError(error); }
}
