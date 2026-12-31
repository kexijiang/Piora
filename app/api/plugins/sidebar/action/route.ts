import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { InvalidJsonBodyError, JsonBodyTooLargeError, parseJsonWithinLimit } from "@/lib/bounded-json";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { enqueueSidebarAction } from "@/lib/sidebar-plugins/actions";
import { SIDEBAR_JSON_LIMIT } from "@/lib/sidebar-plugins/catalog";

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return new Response(null, { status: 403 });
  if (!hasJsonContentType(request)) return new Response(null, { status: 415 });
  try {
    const body = await parseJsonWithinLimit(request, SIDEBAR_JSON_LIMIT);
    const status = await enqueueSidebarAction(getAgentDir(), body);
    return new Response(null, { status });
  } catch (error) {
    const status = error instanceof JsonBodyTooLargeError ? 413 : error instanceof InvalidJsonBodyError ? 400 : 500;
    return new Response(null, { status });
  }
}
