import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { assertSSHV2, readSSHSettings, writeSSHSettings } from "@/lib/ssh/settings";
import { sshRouteError } from "@/lib/ssh/access";

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    assertSSHV2();
    return Response.json(readSSHSettings(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return sshRouteError(error); }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "Expected JSON" }, { status: 415 });
  try {
    const input = await parseJsonWithinLimit(request, 1024);
    assertSSHV2();
    return Response.json(writeSSHSettings(input));
  } catch (error) { return sshRouteError(error); }
}
