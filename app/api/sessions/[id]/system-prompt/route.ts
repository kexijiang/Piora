import { SessionManager } from "@earendil-works/pi-coding-agent";
import { NextResponse } from "next/server";

import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import { resolveSessionAgentRuntimeProfile } from "@/lib/agent-profile-store";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  appendSessionSystemPromptBinding,
  createSessionSystemPromptBinding,
  readLatestSessionSystemPromptBinding,
  selectionForSessionSystemPromptBinding,
} from "@/lib/session-system-prompt";
import { invalidateSessionListCache, resolveSessionPath } from "@/lib/session-reader";
import { readRecordedSystemPrompt, readSessionPromptBinding } from "@/lib/session-read-repository";
import { readProjectSystemPromptConfig } from "@/lib/system-prompt-config";
import type { SystemPromptSelection } from "@/lib/system-prompt-types";
import { resolveProject } from "@/lib/worktree";

function parseSelection(value: unknown): SystemPromptSelection {
  if (!value || typeof value !== "object") throw new Error("Invalid system prompt selection.");
  const source = value as { mode?: unknown; templateId?: unknown };
  if (source.mode === "default") return { mode: "default" };
  if (source.mode === "template" && typeof source.templateId === "string") {
    return { mode: "template", templateId: source.templateId };
  }
  throw new Error("Invalid system prompt selection.");
}

async function readBinding(id: string, signal?: AbortSignal) {
  const live = getRpcSession(id);
  if (live?.isAlive()) return live.getSystemPromptBinding();
  const filePath = await resolveSessionPath(id);
  if (!filePath) return undefined;
  return readSessionPromptBinding(filePath, signal);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    if (new URL(request.url).searchParams.get("view") === "effective") {
      const live = getRpcSession(id);
      const headers = { "Cache-Control": "no-store" };
      if (live?.isAlive()) {
        return NextResponse.json({ source: "live", systemPrompt: live.getEffectiveSystemPrompt() }, { headers });
      }
      const path = await resolveSessionPath(id);
      if (!path) return NextResponse.json({ error: "Session not found" }, { status: 404 });
      const systemPrompt = await readRecordedSystemPrompt(path, request.signal);
      return NextResponse.json({ source: "recorded", systemPrompt }, { headers });
    }
    const binding = await readBinding(id, request.signal);
    if (binding === undefined) return NextResponse.json({ error: "Session not found" }, { status: 404 });
    return NextResponse.json({ binding, selection: selectionForSessionSystemPromptBinding(binding) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const runtimeProfile = getAgentRuntimeProfile();
    if (runtimeProfile !== "normal") {
      return NextResponse.json({ error: "System prompt templates are available only for normal sessions." }, { status: 409 });
    }
    const body = await request.json() as { selection?: unknown };
    const selection = parseSelection(body.selection);
    const live = getRpcSession(id);
    if (live?.isAlive()) {
      if (live.isRunning()) return NextResponse.json({ error: "Wait for the current task to finish before changing the system prompt." }, { status: 409 });
      const binding = await live.setSystemPromptBinding(selection);
      const state = await live.send({ type: "get_state" }) as { systemPrompt?: string };
      return NextResponse.json({
        binding,
        selection: selectionForSessionSystemPromptBinding(binding),
        systemPrompt: state.systemPrompt ?? null,
      });
    }

    const filePath = await resolveSessionPath(id);
    if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });
    await resolveSessionAgentRuntimeProfile(id, runtimeProfile);
    const manager = SessionManager.open(filePath);
    const previous = readLatestSessionSystemPromptBinding(manager.getEntries());
    const { projectRoot } = await resolveProject(manager.getCwd());
    const binding = createSessionSystemPromptBinding(selection, readProjectSystemPromptConfig(projectRoot), previous);
    appendSessionSystemPromptBinding(manager, binding);
    invalidateSessionListCache();
    return NextResponse.json({ binding, selection: selectionForSessionSystemPromptBinding(binding) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
