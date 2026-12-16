import { InvalidJsonBodyError, JsonBodyTooLargeError, parseJsonWithinLimit } from "@/lib/bounded-json";
import { readHiddenPanelTools, writeHiddenPanelTools } from "@/lib/workspace/panel-tool-store";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export function GET() {
  return Response.json({ hidden: readHiddenPanelTools() }, { headers });
}

export async function PUT(request: Request) {
  try {
    const body = await parseJsonWithinLimit(request, 1024) as { hidden?: unknown } | null;
    return Response.json({ hidden: writeHiddenPanelTools(body?.hidden) }, { headers });
  } catch (error) {
    const status = error instanceof JsonBodyTooLargeError ? 413
      : error instanceof InvalidJsonBodyError || error instanceof TypeError ? 400 : 500;
    return Response.json({ error: status === 500 ? "Could not save panel tools." : "Invalid panel tools." }, { status, headers });
  }
}
