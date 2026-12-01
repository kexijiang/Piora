import { readEntryResource, entryResourceError } from "@/lib/session-index/entry-resource";
import { isHistoryImageMime, rawHistoryImage } from "@/lib/session-index/payload-projection";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; entryId: string }> }) {
  const { id, entryId } = await params;
  const value = new URL(request.url).searchParams.get("block");
  const position = value !== null && /^\d{1,8}$/.test(value) ? Number(value) : -1;
  if (position < 0) return Response.json({ error: "Valid image block is required" }, { status: 400 });

  try {
    const entry = await readEntryResource(id, entryId, request, "sessionMedia");
    const content = entry?.type === "message" ? (entry.message as { content?: unknown }).content
      : entry?.type === "custom_message" ? entry.content : undefined;
    const image = Array.isArray(content) ? rawHistoryImage(content[position]) : null;
    if (!image) return Response.json({ error: "Image not found" }, { status: 404 });
    if (!isHistoryImageMime(image.mimeType)) return Response.json({ error: "Unsupported image format" }, { status: 415 });
    const bytes = Buffer.from(image.data, "base64");
    return new Response(bytes, { headers: {
      "Content-Type": image.mimeType, "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return entryResourceError(error); }
}
