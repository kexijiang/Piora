import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join, resolve } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { getRpcSession, invalidateServicesCache } from "@/lib/rpc-manager";
import { isApiRequestAllowed, hasJsonContentType } from "@/lib/request-security";
import { nativeMcpSignIn } from "@/lib/native-mcp/connection-controls";
import {
  loadNativeMcpConfig, nativeMcpPreferencesPath, readNativeMcpPreferences, writeNativeMcpPreferences,
  updateNativeMcpServer, NATIVE_MCP_EXPOSURES, type NativeMcpExposure,
} from "@/lib/native-mcp-config";

export const dynamic = "force-dynamic";

async function context(cwd: string, sessionId?: string) {
  if (!cwd || !isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) throw new Error("Access denied");
  const session = sessionId ? getRpcSession(sessionId) : undefined;
  // Browsed sessions need not have a live wrapper (including after idle expiry).
  // Configuration remains scoped by the workspace allow-list; live-only actions
  // below still require the matching wrapper and its native controller.
  if (session && resolve(session.inner.sessionManager.getCwd()) !== resolve(cwd)) throw new Error("Session does not belong to this workspace");
  const agentDir = getAgentDir();
  const live = session?.nativeMcp?.snapshot();
  // Match SettingsManager.create(cwd, agentDir) in session startup. Piora has
  // no separate Project Trust flow, so an idle session must use the same policy.
  const projectTrusted = live?.projectTrusted ?? true;
  return { cwd, agentDir, session, projectTrusted, live };
}
type Context = Awaited<ReturnType<typeof context>>;
function view(ctx: Context) {
  const config = loadNativeMcpConfig(ctx.agentDir, ctx.cwd, ctx.projectTrusted);
  const live = ctx.session?.nativeMcp?.snapshot();
  const liveStates = new Map(live?.servers.map(server => [server.name, server]) ?? []);
  const globals = new Map(loadNativeMcpConfig(ctx.agentDir, ctx.cwd, false).servers.map(entry => [entry.name, entry.config]));
  return { enabled: readNativeMcpPreferences(ctx.agentDir).enabled, projectTrusted: ctx.projectTrusted,
    owner: live?.owner ?? "not-started", live: !!live,
    running: ctx.session?.isRunning?.() ?? false,
    paths: {
      global: join(ctx.agentDir, "mcp.json"), preferences: nativeMcpPreferencesPath(ctx.agentDir),
      ...(ctx.projectTrusted ? { project: join(ctx.cwd, ".pi", "mcp.json") } : {}),
    },
    diagnostics: config.errors,
    servers: [...config.servers.map(entry => {
      const state = liveStates.get(entry.name);
      return { name: entry.name, source: entry.source, scope: entry.scope,
        override: entry.override, enabled: entry.config.enabled !== false,
        signIn: nativeMcpSignIn(entry.config), commandIssue: state?.commandIssue,
        ...(entry.scope === "global" && globals.has(entry.name) ? { globalSettings: { enabled: globals.get(entry.name)!.enabled !== false, exposure: globals.get(entry.name)!.exposure ?? "codemode" } } : {}),
        exposure: entry.config.exposure ?? "codemode", transport: "url" in entry.config ? "http" : "stdio",
        endpoint: "url" in entry.config ? new URL(entry.config.url).origin : entry.config.command,
        state: state?.state ?? (entry.config.enabled === false ? "disabled" : "configured"),
        liveEndpoint: state?.endpoint, configurationCurrent: state?.configurationCurrent,
        connectionAuthorized: state?.connectionAuthorized ?? false,
        tools: state?.tools ?? [], resources: state?.resources ?? false, owner: live?.owner ?? "not-started" };
    }), ...(live?.servers.filter(server => server.scope === "extension" && !config.servers.some(entry => entry.name === server.name)) ?? [])],
    reloadRequired: live?.reloadRequired ?? false,
  };
}
function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "MCP operation failed";
  return NextResponse.json({ error: message }, { status: message === "Access denied" ? 403 : 400 });
}

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  try { return NextResponse.json(view(await context(params.get("cwd") ?? "", params.get("sessionId") ?? undefined))); }
  catch (error) { return errorResponse(error); }
}
export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  try {
    const text = await request.text();
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("MCP request is too large");
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { throw new Error("Invalid MCP request JSON"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid MCP request");
    const ctx = await context(typeof body.cwd === "string" ? body.cwd : "", typeof body.sessionId === "string" ? body.sessionId : undefined);
    if (body.action === "integration" && typeof body.enabled === "boolean") {
      writeNativeMcpPreferences(ctx.agentDir, { ...readNativeMcpPreferences(ctx.agentDir), enabled: body.enabled });
    } else if (body.action === "approve-registered" && typeof body.name === "string" && typeof body.enabled === "boolean") {
      if (!ctx.session?.nativeMcp) throw new Error("Open a normal session to approve a registered server");
      ctx.session.nativeMcp.approveRegistered(body.name, body.enabled);
    } else if (body.action === "server" && typeof body.name === "string" && (body.scope === "global" || body.scope === "project")) {
      if (body.exposure !== undefined && !NATIVE_MCP_EXPOSURES.includes(body.exposure as NativeMcpExposure)) throw new Error("Unsupported MCP exposure");
      if (body.enabled !== undefined && typeof body.enabled !== "boolean" || body.remove !== undefined && typeof body.remove !== "boolean" || body.restoreInheritance !== undefined && typeof body.restoreInheritance !== "boolean") throw new Error("Invalid MCP operation");
      updateNativeMcpServer(ctx.agentDir, ctx.cwd, ctx.projectTrusted, { name: body.name, scope: body.scope,
        config: body.config, enabled: body.enabled as boolean | undefined, exposure: body.exposure as NativeMcpExposure | undefined, remove: body.remove as boolean | undefined, restoreInheritance: body.restoreInheritance as boolean | undefined });
    } else throw new Error("Invalid MCP operation");
    invalidateServicesCache();
    return NextResponse.json(view(ctx));
  } catch (error) { return errorResponse(error); }
}
