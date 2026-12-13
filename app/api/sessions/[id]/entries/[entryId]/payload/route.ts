import { readEntryResource, entryResourceError } from "@/lib/session-index/entry-resource";
import { entryToUiMessage } from "@/lib/session-reader";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; entryId: string }> }) {
  const { id, entryId } = await params;
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind");
  const toolCallId = query.get("toolCallId");
  if ((kind !== "toolCall" && kind !== "toolResult" && kind !== "message" && kind !== "assistantText")
    || kind === "toolCall" && (!toolCallId || toolCallId.length > 256)
    || toolCallId && toolCallId.length > 256) {
    return Response.json({ error: "Invalid history payload request" }, { status: 400 });
  }

  try {
    const entry = await readEntryResource(id, entryId, request, "sessionPayload");
    const message = entry && entryToUiMessage(entry, { deferThinking: false });
    if (!message) return Response.json({ error: "History entry not found" }, { status: 404 });
    const headers = { "Cache-Control": "private, no-store" };
    // Visible replies need their own text. Do not transfer images, tool
    // arguments, provider metadata or thinking to expand a clipped answer.
    if (kind === "assistantText") {
      if (message.role !== "assistant") return Response.json({ error: "Assistant reply not found" }, { status: 404 });
      const texts = message.content.flatMap((part,index) => part.type === "text" ? [{ index, text: part.text }] : []);
      return Response.json({ texts, hasTools: message.content.some(part => part.type === "toolCall") }, { headers });
    }
    if (kind === "message") return Response.json({ message }, { headers });
    if (kind === "toolResult" && message.role === "toolResult" && (!toolCallId || message.toolCallId === toolCallId)) {
      return Response.json({ result: message }, { headers });
    }
    if (kind === "toolCall" && message.role === "assistant") {
      const block = message.content.find(item => item.type === "toolCall" && item.toolCallId === toolCallId);
      if (block) return Response.json({ block }, { headers });
    }
    return Response.json({ error: "Tool payload not found" }, { status: 404 });
  } catch (error) { return entryResourceError(error); }
}
