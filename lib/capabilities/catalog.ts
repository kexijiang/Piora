import type { PluginsResponse, SkillsResponse } from "../api-types";
import type { AutomationSummary } from "../automation-types";
import type { ExtensionsResponse } from "../extension-config";
import type { SessionCapabilitiesState } from "../session-capabilities";

export const sources = ["tools", "extensions", "plugins", "skills", "mcp", "models", "automations"] as const;
export type Source = typeof sources[number];
export type CapabilityKind = Source | "knowledge";
export type CapabilityAction = "toggle" | "check" | "upgrade" | "remove";
export interface Capability {
  kind: CapabilityKind;
  name: string;
  enabled: boolean;
  scope: "global" | "project" | "session";
  health: "loaded" | "configured" | "unavailable" | "failed" | "disabled";
  version?: string;
  actions: CapabilityAction[];
  ref?: string;
  package?: string;
}
export interface Catalog {
  items: Capability[];
  failed: Source[];
  tools?: { enabled: string[]; revision: number };
}
interface McpEntry {
  name: string; scope: string; enabled?: boolean; state: string; resources?: boolean;
}
interface Inventory {
  tools: { capabilities: SessionCapabilitiesState };
  extensions: ExtensionsResponse;
  plugins: PluginsResponse;
  skills: SkillsResponse;
  mcp: { enabled: boolean; servers: McpEntry[] };
  models: { modelList: { id: string; name: string; provider: string }[]; modelError?: string };
  automations: { automations: AutomationSummary[] };
}

// Only expose management identifiers. Never forward model credentials, automation prompts,
// connector commands, resource contents, or session-specific tool grants to the directory.
export function catalogSection(data: Partial<Inventory>): Capability[] {
  const items: Capability[] = [];
  for (const tool of data.tools?.capabilities.items ?? []) {
    if (tool.toolNames.includes("piora_room")) continue;
    items.push({ kind: "tools", name: tool.label, enabled: tool.enabled, scope: "project", ref: tool.id,
      health: !tool.available ? "unavailable" : tool.enabled ? "loaded" : "disabled",
      actions: tool.available ? ["toggle"] : [] });
  }
  for (const ext of data.extensions?.extensions ?? []) {
    items.push({ kind: "extensions", name: ext.name, enabled: ext.enabled, ref: ext.id,
      scope: ext.builtIn || ext.scope === "user" ? "global" : ext.scope === "temporary" ? "session" : "project",
      health: ext.enabled ? "configured" : "disabled", actions: ext.configurable && !ext.required ? ["toggle"] : [] });
  }
  for (const pkg of data.plugins?.packages ?? []) {
    items.push({ kind: "plugins", name: pkg.packageName || pkg.source, enabled: !pkg.disabled, scope: pkg.scope,
      version: pkg.version ?? pkg.configuredVersion, ref: pkg.source,
      health: pkg.status === "missing" ? "unavailable" : pkg.status === "installed" ? "configured" : pkg.status,
      actions: ["toggle", "upgrade", "remove"] });
  }
  for (const skill of data.skills?.skills ?? []) {
    const install = skill.install;
    items.push({ kind: "skills", name: skill.name, enabled: !skill.disableModelInvocation,
      scope: install?.scope ?? (skill.sourceInfo.scope === "project" ? "project" : "global"),
      health: skill.disableModelInvocation ? "disabled" : "loaded", version: install?.versionHash ?? install?.ref,
      ref: skill.filePath, package: install?.package,
      actions: install?.canCheckForUpdates ? ["toggle", "check"] : ["toggle"] });
  }
  const mcpEnabled = data.mcp?.enabled !== false;
  for (const server of data.mcp?.servers ?? []) {
    const scope = server.scope === "global" ? "global" : server.scope === "project" ? "project" : "session";
    // A saved per-server option is not effective while integration is off.
    // Extension-registered servers supply live state without a saved option.
    const enabled = mcpEnabled && (server.enabled ?? server.state !== "disabled");
    const health = !enabled ? "disabled" : server.state === "connected" ? "loaded"
      : ["failed", "error", "disconnected"].includes(server.state) ? "failed"
      : ["disabled", "approval-required", "needs-auth", "closed"].includes(server.state) ? "unavailable" : "configured";
    items.push({ kind: "mcp", name: server.name, enabled, scope, health, ref: server.name,
      actions: scope === "session" ? [] : mcpEnabled ? ["toggle", "remove"] : ["remove"] });
    if (server.resources) items.push({ kind: "knowledge", name: server.name, enabled, scope, health, actions: [] });
  }
  for (const model of data.models?.modelList ?? []) {
    items.push({ kind: "models", name: model.provider + " / " + (model.name || model.id), enabled: true,
      scope: "global", health: "configured", actions: [] });
  }
  for (const task of data.automations?.automations ?? []) {
    const enabled = task.status === "ACTIVE";
    items.push({ kind: "automations", name: task.name, enabled, ref: task.id,
      scope: task.target.type === "session" ? "session" : "project",
      health: task.latestRun?.status === "failed" ? "failed" : !enabled ? "disabled" :
        task.latestRun?.status === "succeeded" ? "loaded" : "configured",
      actions: ["toggle"] });
  }
  return items;
}

export async function readCatalog(read: (source: Source) => Promise<unknown>): Promise<Catalog> {
  const result: Catalog = { items: [], failed: [] };
  const sections = await Promise.allSettled(sources.map(async source => {
    const data = await read(source);
    if (data === undefined) return [];
    if (source === "models" && (data as Inventory["models"]).modelError) throw new Error("models unavailable");
    if (source === "tools") {
      const { policy } = (data as Inventory["tools"]).capabilities;
      result.tools = { revision: policy.revision, enabled: policy.enabledCapabilityIds };
    }
    return catalogSection({ [source]: data });
  }));
  sections.forEach((section, index) => {
    if (section.status === "fulfilled") result.items.push(...section.value);
    else result.failed.push(sources[index]);
  });
  return result;
}
