import { isApiRequestAllowed } from "@/lib/request-security";
import { requireSSHSession } from "@/lib/ssh/access";
import { fileError, filePath } from "@/lib/ssh/remote-files";
import { uploadFile } from "@/lib/ssh/upload";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    const session = requireSSHSession(request, (await context.params).id);
    const path = filePath(request);
    const overwrite = new URL(request.url).searchParams.get("overwrite") === "1";
    const result = await session.withTransfer((sftp, signal) =>
      uploadFile(sftp, path, request, AbortSignal.any([signal, request.signal]), { overwrite }));
    return Response.json(result);
  } catch (error) { return fileError(error); }
}
