import { GET as tools } from "../project-tools/route";
import { GET as extensions } from "../extensions/route";
import { GET as plugins } from "../plugins/route";
import { GET as skills } from "../skills/route";
import { GET as mcp } from "../mcp/route";
import { GET as models } from "../models/route";
import { GET as automations } from "../automations/route";
import { readCatalog } from "@/lib/capabilities/catalog";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";
const loaders = { tools, extensions, plugins, skills, mcp, models, automations };

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted request" }, { status: 403 });
  const url = new URL(request.url);
  const cwd = url.searchParams.get("cwd")?.trim();
  if (cwd && !isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }
  const catalog = await readCatalog(async source => {
    const target = new URL("/api/" + source, url);
    if (cwd && source !== "automations") target.searchParams.set("cwd", cwd);
    if (!cwd && ["extensions", "plugins", "mcp", "tools"].includes(source)) return undefined;
    if (source === "mcp" && cwd && url.searchParams.has("sessionId")) {
      target.searchParams.set("sessionId", url.searchParams.get("sessionId")!);
    }
    const response = await loaders[source](new Request(target, { headers: request.headers, signal: request.signal }));
    if (!response.ok) throw new Error(source);
    return response.json();
  });
  return Response.json(catalog, { headers: { "Cache-Control": "no-store" } });
}
