import { invalidateModelsCache } from "@/lib/models-cache";
import { readProviderNames, saveProviderName } from "@/lib/models/provider-names";

export const dynamic = "force-dynamic";

export async function GET() {
  try { return Response.json({ names: Object.fromEntries(readProviderNames()) }); }
  catch (error) { return Response.json({ error: String(error) }, { status: 500 }); }
}

export async function PATCH(req: Request) {
  const body = await req.json().catch(() => null) as { provider?: unknown; name?: unknown } | null;
  if (typeof body?.provider !== "string" || !body.provider.trim()
    || typeof body.name !== "string" || !body.name.trim() || /[\r\n]/.test(body.name)) {
    return Response.json({ error: "A provider ID and a non-empty name are required" }, { status: 400 });
  }
  const name = body.name.trim();
  try {
    saveProviderName(body.provider, name);
    invalidateModelsCache();
    return Response.json({ name });
  } catch (error) {
    return Response.json({ error: String(error) }, { status: 500 });
  }
}
