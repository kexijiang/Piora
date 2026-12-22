import { parseJsonWithinLimit, JsonBodyTooLargeError } from "../bounded-json";
import { promptBrowserPreview } from "../prompt-run-registry";
import { isValidSessionId } from "../session-file-references-core";
import { hasJsonContentType, isApiRequestAllowed } from "../request-security";
import {
  isDesktopTokenEnabled, isValidBasicAuthorization, isValidDesktopToken, PI_DESKTOP_TOKEN_HEADER,
} from "../web-auth";
import type { BrowserPreviewTarget } from "./preview-contract";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const empty = (status: number) => new Response(null, { status, headers });

export function canViewBrowserPreview(request: Request) {
  if (!isApiRequestAllowed(request)) return false;
  if (isDesktopTokenEnabled()) return isValidDesktopToken(request.headers.get(PI_DESKTOP_TOKEN_HEADER));
  if (process.env.PI_WEB_PASSWORD) return isValidBasicAuthorization(request.headers.get("authorization"));
  const host = request.headers.get("host")?.toLowerCase() ?? "";
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

function validTarget(target: unknown): target is BrowserPreviewTarget {
  if (!target || typeof target !== "object") return false;
  const values = target as Record<string, unknown>;
  return ["runId", "previewId", "toolCallId", "pageToken"].every(k =>
    typeof values[k] === "string" && !!values[k] && values[k].length <= 512);
}

export async function getPreview(request: Request, context: Context) {
  if (!canViewBrowserPreview(request)) return empty(403);
  const { id } = await context.params;
  if (!isValidSessionId(id)) return empty(400);
  try {
    const state = await promptBrowserPreview(id)?.state();
    if (!state) return empty(204);
    return Response.json(state, { headers });
  } catch { return empty(503); }
}

export async function getFrame(request: Request, context: Context) {
  if (!canViewBrowserPreview(request)) return empty(403);
  const { id } = await context.params;
  const target = {
    runId: request.headers.get("X-Preview-Run"),
    previewId: request.headers.get("X-Preview-Id"),
    pageToken: request.headers.get("X-Preview-Page"),
    toolCallId: request.headers.get("X-Preview-Call"),
  };
  const size = request.headers.get("X-Preview-Size");
  if (!isValidSessionId(id) || !validTarget(target) || (size !== "expanded" && size !== "card")) return empty(400);
  const preview = promptBrowserPreview(id);
  if (!preview) return empty(404);
  try {
    const frame = await preview.frame(target, size);
    if (!frame || request.signal.aborted) return empty(409);
    return new Response(new Uint8Array(frame), { headers: { ...headers, "Content-Type": "image/jpeg",
      "X-Preview-Id": target.previewId, "X-Preview-Page": target.pageToken } });
  } catch { return empty(503); }
}

export async function changeControl(request: Request, context: Context) {
  // Electron injects this second header only on requests from the trusted main frame.
  if (!canViewBrowserPreview(request) || !isValidDesktopToken(request.headers.get("X-Piora-Browser-Owner"))) return empty(403);
  if (!hasJsonContentType(request)) return empty(415);
  const { id } = await context.params;
  if (!isValidSessionId(id)) return empty(400);
  const preview = promptBrowserPreview(id);
  if (!preview) return empty(404);
  let body: unknown;
  try { body = await parseJsonWithinLimit(request, 4096); }
  catch (error) { return empty(error instanceof JsonBodyTooLargeError ? 413 : 400); }
  if (!validTarget(body) || !("action" in body) || (body.action !== "take" && body.action !== "return")) return empty(400);
  try { return empty(await preview.control(body.action, body) ? 204 : 409); }
  catch { return empty(409); }
}
