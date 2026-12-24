import { isApiRequestAllowed } from "@/lib/request-security";
import { requireSSHSession } from "@/lib/ssh/access";
import { assertSSHV2 } from "@/lib/ssh/settings";
import { fileError, filePath, readText } from "@/lib/ssh/remote-files";
import { uploadFile } from "@/lib/ssh/upload";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    assertSSHV2();
    const session = requireSSHSession(request, (await context.params).id);
    const path = filePath(request);
    const result = await session.withTransfer((sftp, signal) =>
      readText(sftp, path, AbortSignal.any([signal, request.signal])));
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return fileError(error); }
}

export async function PUT(request: Request, context: Context) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    assertSSHV2();
    const session = requireSSHSession(request, (await context.params).id);
    const path = filePath(request);
    const textVersion = request.headers.get("if-match")?.match(/^"([a-f0-9]{64})"$/)?.[1];
    if (!textVersion) return Response.json({ error: "File version required" }, { status: 428 });
    const result = await session.withTransfer((sftp, signal) =>
      uploadFile(sftp, path, request, AbortSignal.any([signal, request.signal]), { overwrite: true, textVersion }));
    return Response.json(result);
  } catch (error) { return fileError(error); }
}
