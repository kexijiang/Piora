import { NextResponse } from "next/server";
import { normalizeToolCalls } from "@/lib/normalize";
import { entryResourceError, readEntryResource } from "@/lib/session-index/entry-resource";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  const { id, entryId } = await params;
  const query = new URL(req.url).searchParams;
  const blockIndexParam = query.get("blockIndex");
  const blockIndex = blockIndexParam === null ? Number.NaN : Number(blockIndexParam);
  if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) {
    return NextResponse.json({ error: "Valid blockIndex is required" }, { status: 400 });
  }

  try {
    const entry = await readEntryResource(id, entryId, req, "sessionPayload");
    if (!entry || entry.type !== "message" || entry.message.role !== "assistant") {
      return NextResponse.json({ error: "Assistant message not found" }, { status: 404 });
    }

    const message = query.get("view") === "normalized" ? normalizeToolCalls(entry.message) : entry.message;
    const block = message.role === "assistant" && message.content[blockIndex];
    if (!block || block.type !== "thinking") {
      return NextResponse.json({ error: "Thinking block not found" }, { status: 404 });
    }

    return NextResponse.json({ thinking: block.thinking });
  } catch (error) {
    return entryResourceError(error);
  }
}
