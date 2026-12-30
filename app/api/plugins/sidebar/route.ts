import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isApiRequestAllowed } from "@/lib/request-security";
import { readSidebarClients, sidebarRuntime } from "@/lib/sidebar-plugins/catalog";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return new Response(null, { status: 403 });
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  try {
    const clients = await readSidebarClients(getAgentDir());
    if (new URL(request.url).searchParams.get("states") === "1") {
      return Response.json({ states: Object.fromEntries(clients.map(({ id, state }) => [id, state ?? null])) }, { headers });
    }
    if (!clients.length) return Response.json({ clients }, { headers });
    return Response.json({ clients, runtime: await sidebarRuntime() }, { headers });
  } catch {
    return Response.json({ error: "Sidebar clients unavailable" }, { headers, status: 500 });
  }
}
