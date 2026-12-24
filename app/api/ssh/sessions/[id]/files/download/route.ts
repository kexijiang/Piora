import { isApiRequestAllowed } from "@/lib/request-security";
import { requireSSHSession } from "@/lib/ssh/access";
import { fileError, filePath, streamDownload } from "@/lib/ssh/remote-files";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    const session = requireSSHSession(request, (await context.params).id);
    const path = filePath(request);
    const lease = session.beginTransfer();
    try {
      const signal = AbortSignal.any([request.signal, lease.signal]);
      return await streamDownload(await session.sftp(), path, signal, () => lease.release());
    } catch (error) { lease.release(); throw error; }
  } catch (error) { return fileError(error); }
}
