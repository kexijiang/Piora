import { serverPerfControl } from "@/lib/perf-diagnostic";

export async function POST(request: Request) {
  const hostname = new URL(request.url).hostname;
  if (!process.env.PIORA_PERF_SERVER_DIR || !["127.0.0.1", "localhost", "[::1]"].includes(hostname)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  try {
    return Response.json(await serverPerfControl(await request.json()));
  } catch (error) {
    return Response.json({ error: String(error) }, { status: 400 });
  }
}
