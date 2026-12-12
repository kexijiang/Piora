import { historyErrorResponse, historyJson, readHistorySnapshot, readHistoryVersion, requireHistoryLeaf } from "@/lib/session-history-store";
import { historyBranchKey } from "@/lib/session-history";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    if (new URL(request.url).searchParams.has("versionOnly")) return historyJson({ version: await readHistoryVersion(id) });
    const snapshot = await readHistorySnapshot(id);
    const query = new URL(request.url).searchParams;
    if (query.has("branchKey")) {
      const leaf = requireHistoryLeaf(snapshot, query.get("leafId"));
      return historyJson({ branchKey: historyBranchKey(snapshot.index.nodes, leaf) });
    }
    return historyJson(snapshot.index);
  } catch (error) { return historyErrorResponse(error); }
}
