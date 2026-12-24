import { basename } from "node:path";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { identityWorkspace } from "@/lib/identities/direct";
import {
  applyEnvChangesToLiveSessions,
  inspectAffectedEnvSessions,
} from "@/lib/identities/env-runtime";
import {
  exportScopeEnvRedacted,
  importScopeEnvText,
  importSystemEnvKeys,
  listSystemEnvKeys,
  readMaskedScopeEntries,
  resolveEffectiveEnv,
  revealScopeEntry,
  saveScopeEntries,
  type EnvScope,
} from "@/lib/identities/env-store";
import { IdentityError, identityText, readDirectory, requireIdentity } from "@/lib/identities/store";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { teamApiError } from "@/lib/team-api";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: NO_STORE_HEADERS });

function failure(error: unknown) {
  if (
    error instanceof Error
    && error.name === "IdentityError"
    && "status" in error
    && typeof error.status === "number"
    && Number.isInteger(error.status)
    && error.status >= 400
    && error.status < 600
  ) {
    return json({ error: error.message }, error.status);
  }
  return teamApiError(error);
}

function assertGuard(request: Request, requireJsonBody: boolean): Response | undefined {
  if (!isApiRequestAllowed(request)) {
    return json({ error: "Untrusted request origin" }, 403);
  }
  if (requireJsonBody && !hasJsonContentType(request)) {
    return json({ error: "Content-Type must be application/json" }, 415);
  }
  return undefined;
}

async function resolveOptionalWorkspace(cwd: unknown): Promise<{ projectRoot?: string; label?: string }> {
  if (typeof cwd !== "string" || !cwd.trim()) return {};
  const resolved = await identityWorkspace(cwd);
  if (!resolved.projectRoot) return {};
  return {
    projectRoot: resolved.projectRoot,
    label: basename(resolved.projectRoot) || resolved.projectRoot,
  };
}

function buildSnapshot(identityId?: string, workspace?: { projectRoot?: string; label?: string }) {
  const identityEntries = identityId ? readMaskedScopeEntries("identity", identityId) : [];
  const workspaceEntries = workspace?.projectRoot ? readMaskedScopeEntries("workspace", workspace.projectRoot) : [];
  const resolved = resolveEffectiveEnv({ identityId, projectRoot: workspace?.projectRoot });
  const identityLive = identityId
    ? inspectAffectedEnvSessions("identity", identityId)
    : { total: 0, idle: 0, busy: 0 };
  const workspaceLive = workspace?.projectRoot
    ? inspectAffectedEnvSessions("workspace", workspace.projectRoot)
    : { total: 0, idle: 0, busy: 0 };

  return {
    identityEntries,
    workspaceEntries,
    ...(workspace?.projectRoot ? { workspaceRoot: workspace.projectRoot, workspaceLabel: workspace.label } : {}),
    effective: resolved.effective,
    liveSessions: {
      identity: { total: identityLive.total, idle: identityLive.idle, busy: identityLive.busy },
      workspace: { total: workspaceLive.total, idle: workspaceLive.idle, busy: workspaceLive.busy },
    },
  };
}

function parseScope(raw: unknown): EnvScope {
  if (raw === "identity" || raw === "workspace") return raw;
  throw new IdentityError("无效的环境变量作用域。");
}

function assertIdentityExists(id: unknown): string {
  const identityId = identityText(id, 160);
  requireIdentity(readDirectory(), identityId, true);
  return identityId;
}

export async function GET(request: Request) {
  const blocked = assertGuard(request, false);
  if (blocked) return blocked;
  try {
    const url = new URL(request.url);
    const rawIdentityId = url.searchParams.get("identityId");
    const rawCwd = url.searchParams.get("cwd");
    const identityId = rawIdentityId ? assertIdentityExists(rawIdentityId) : undefined;
    const workspace = await resolveOptionalWorkspace(rawCwd);
    if (!identityId && !workspace.projectRoot) {
      throw new IdentityError("请提供智能体标识或有效工作区路径。");
    }
    return json(buildSnapshot(identityId, workspace));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const blocked = assertGuard(request, true);
  if (blocked) return blocked;
  try {
    const data = await parseJsonWithinLimit(request, 256 * 1024) as Record<string, unknown>;
    const action = typeof data?.action === "string" ? data.action : "";
    if (action === "systemKeys") {
      return json({ keys: listSystemEnvKeys() });
    }

    const identityId = data.identityId ? assertIdentityExists(data.identityId) : undefined;
    const workspace = await resolveOptionalWorkspace(data.cwd);
    const scope = parseScope(data.scope);
    const target = scope === "identity" ? identityId : workspace.projectRoot;
    if (!target) {
      throw new IdentityError(scope === "identity" ? "请指定智能体。" : "请先选择有效工作区。");
    }

    switch (action) {
      case "save": {
        saveScopeEntries(scope, target, data.entries);
        return json(buildSnapshot(identityId, workspace));
      }
      case "reveal": {
        const key = identityText(data.key, 128);
        return json(revealScopeEntry(scope, target, key));
      }
      case "importSystem": {
        const result = importSystemEnvKeys(scope, target, data.keys);
        return json({ ...buildSnapshot(identityId, workspace), importedCount: result.importedCount });
      }
      case "export": {
        const format = data.format === "json" ? "json" : "dotenv";
        return json({ format, content: exportScopeEnvRedacted(scope, target, format) });
      }
      case "import": {
        const format = data.format === "json" || data.format === "dotenv" ? data.format : "auto";
        const content = typeof data.content === "string" ? data.content : "";
        const result = importScopeEnvText(scope, target, content, format);
        return json({
          ...buildSnapshot(identityId, workspace),
          importedCount: result.importedCount,
          skippedRedactedCount: result.skippedRedactedCount,
        });
      }
      case "apply": {
        const applied = applyEnvChangesToLiveSessions(scope, target);
        return json({
          ...buildSnapshot(identityId, workspace),
          restartedCount: applied.restartedCount,
          busyCount: applied.busyCount,
        });
      }
      default:
        throw new IdentityError("不支持的环境变量操作。");
    }
  } catch (error) {
    return failure(error);
  }
}
