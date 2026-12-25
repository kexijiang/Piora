import { NextResponse } from "next/server";
import { guardAppRequest } from "@/lib/http/guard-app-request";
import { savePromptFiles } from "@/lib/prompt-files";
import { ATTACHMENT_LIMIT_MESSAGE, attachmentsFit, MAX_PROMPT_MATERIAL_BYTES } from "@/lib/prompt-input-policy";

export const runtime = "nodejs";

// Allow multipart framing in addition to the file payload. Count actual bytes
// even for chunked requests, lying Content-Length headers and missing boundaries.
const MAX_BODY = MAX_PROMPT_MATERIAL_BYTES + 1024 * 1024;
const tooLarge = () => NextResponse.json({ error: ATTACHMENT_LIMIT_MESSAGE }, { status: 413 });
const malformed = () => NextResponse.json({ error: "Invalid multipart attachment data." }, { status: 400 });

export async function POST(req: Request) {
  const rejection = guardAppRequest(req);
  if (rejection) return rejection;
  if (Number(req.headers.get("content-length")) >= MAX_BODY) return tooLarge();
  const contentType = req.headers.get("content-type") ?? "";
  if (!req.body || !/^multipart\/form-data\s*;/i.test(contentType)) return malformed();
  let received = 0;
  let form: FormData;
  try {
    const bounded = req.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received >= MAX_BODY) throw new Error(ATTACHMENT_LIMIT_MESSAGE);
        controller.enqueue(chunk);
      },
    }));
    form = await new Response(bounded, { headers: { "content-type": contentType } }).formData();
  } catch {
    return received >= MAX_BODY ? tooLarge() : malformed();
  }
  const files = form.getAll("files");
  if (!files.length || !files.every((file): file is File => file instanceof File)) return malformed();
  if (!attachmentsFit(files)) return tooLarge();
  try {
    return NextResponse.json({ files: await savePromptFiles(files) });
  } catch {
    return NextResponse.json({ error: "Could not save attachments." }, { status: 500 });
  }
}
