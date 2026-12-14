import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { getRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { readInlineWorkflowState } from "@/lib/workflow-runtime";
import { isApiRequestAllowed } from "@/lib/request-security";
import { dialogReplay } from "@/lib/session-index/dialog-replay";
import { readSessionStateBundle } from "@/lib/session-index/session-state-bundle";
import { readSessionTailTimingIds } from "@/lib/session-index/history-response";
import { resolveSessionDetailSource } from "@/lib/session-detail-source";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const query = new URL(req.url).searchParams;
    const rpc = getRpcSession(id);
    if (query.get("view") === "chat" && query.get("include") === "bundle") {
      if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
      if (!/^[\w-]{1,128}$/.test(id)) return NextResponse.json({ error: "Invalid session id" }, { status: 400 });
      const selectTail = query.get("timingSource") === "tail" && !query.has("timingPromptId");
      const source = selectTail ? await resolveSessionDetailSource(id, {
        getLiveSession: getRpcSession, resolveSessionPath, sessionFileExists: existsSync,
      }) : undefined;
      if (selectTail ? !source : !rpc?.isAlive() && !await resolveSessionPath(id)) {
        return NextResponse.json({ error: "Session not found" }, { status: 404 });
      }
      const readTail = source ? () => readSessionTailTimingIds(id, source, req.signal, query.get("fitBranch") === "1") : undefined;
      const bundle = await readSessionStateBundle(id, query, rpc, readTail);
      // Only the opening chat explicitly requests this transient attachment.
      // Do not store it on the runtime, ordinary bundle or history caches.
      const initialDialogs = query.get("dialogs") === "initial" && bundle.running && rpc?.isAlive() && rpc === getRpcSession(id) && rpc.isRunning()
        ? dialogReplay(rpc.getPendingUiRequests?.()) : undefined;
      return NextResponse.json(initialDialogs ? { ...bundle, initialDialogs } : bundle, { headers: { "Cache-Control": "no-store" } });
    }
    if (!await resolveSessionPath(id)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const inlineWorkflow = readInlineWorkflowState(id);
    const workflowFields = inlineWorkflow.status === "ok"
      ? { workflowSnapshot: inlineWorkflow.snapshot, workflowStateStatus: "ok" as const }
      : inlineWorkflow.status === "corrupt"
        ? { workflowStateStatus: "corrupt" as const }
        : {};
    if (!rpc?.isAlive()) {
      return NextResponse.json({ running: false, ...workflowFields });
    }

    const view = query.get("view");
    const state = await rpc.send({ type: "get_state", ...(view === "chat" ? { view } : {}) });
    return NextResponse.json({ running: true, state, ...workflowFields });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
