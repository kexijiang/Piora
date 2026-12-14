import { InvalidJsonBodyError, JsonBodyTooLargeError, parseJsonWithinLimit } from "@/lib/bounded-json";
import { hasJsonContentType } from "@/lib/request-security";
import { maxTransferBytes } from "@/lib/studio/transfer/contracts";
import { requireDesktop, studioAction, studioView } from "@/lib/studio/service";
import { StudioError } from "@/lib/studio/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
async function handle(operation: () => Promise<unknown>) {
  try {
    const result = await operation();
    return result instanceof Response ? result : Response.json(result, { headers });
  } catch (error) {
    const known = error instanceof StudioError ||
      (error instanceof Error && ["StudioError", "IdentityError", "ModelRequestCwdError"].includes(error.name));
    const status = error instanceof JsonBodyTooLargeError ? 413 : error instanceof InvalidJsonBodyError ? 400 :
      known && "status" in error && typeof error.status === "number" ? error.status : 400;
    const message = error instanceof Error && !(error instanceof SyntaxError) ? error.message.slice(0, 500) : "Invalid studio request";
    return Response.json({ error: message }, { status, headers });
  }
}
export function GET(request: Request) {
  return handle(() => studioView(request));
}
export function POST(request: Request) {
  return handle(async () => {
    if (!hasJsonContentType(request)) throw new StudioError("JSON is required", 415);
    const params = new URL(request.url).searchParams;
    const upload = params.has("upload"), transfer = params.has("transfer");
    if (transfer) requireDesktop(request);
    const limit = transfer ? maxTransferBytes + 65_536 : upload ? 12 * 1024 * 1024 : 2 * 1024 * 1024;
    const body = await parseJsonWithinLimit(request, limit);
    const action = (body as { action?: unknown })?.action;
    if (transfer && action !== "copy.preview" && action !== "copy.restore") throw new StudioError("copyFile");
    if (upload && action !== "source.upload" && action !== "table.sheet") throw new StudioError("Invalid upload");
    return studioAction(request, body);
  });
}
