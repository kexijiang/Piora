import { existsSync } from "node:fs";
import { DefaultResourceLoader, getAgentDir, SessionManager, SettingsManager, type SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { resolveSessionAgentRuntimeProfile } from "../agent-profile-store";
import type { AgentRuntimeProfile } from "../agent-runtime-profile";
import { createChatCommandCatalog, templateUsesArguments } from "../chat-command-input";
import { applyExtensionLoadPlan, resolveExtensionLoadPlan } from "../extension-config";
import { NativeMcpController } from "../native-mcp";
import { isLegacyNotesSession } from "../notes-session";
import { resolveSessionPath } from "../session-reader";
import { SessionRuntimeResolverError } from "../session-runtime-resolver";
import { formatSkillDiagnostics } from "./commands/session-commands";

/**
 * Load slash command metadata for a workspace directory without creating an
 * AgentSession, emitting `session_start`, or spawning MCP stdio servers.
 */
export async function readColdCommandsForCwd(
  rawCwd: string | null | undefined,
  runtimeProfile: AgentRuntimeProfile,
) {
  if (runtimeProfile === "device-control") {
    return { commands: [] as SlashCommandInfo[], catalog: createChatCommandCatalog([]) };
  }

  const cwd = rawCwd && existsSync(rawCwd) ? rawCwd : process.cwd();
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const resourceDiagnostics: string[] = [];

  let loader: DefaultResourceLoader;
  let plan: Awaited<ReturnType<typeof resolveExtensionLoadPlan>> | null = null;
  try {
    const extensionPlan = await resolveExtensionLoadPlan({ cwd, agentDir, settingsManager, profile: runtimeProfile });
    const nativeMcp = new NativeMcpController(cwd, agentDir);
    loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      additionalExtensionPaths: extensionPlan.enabledPaths,
      noExtensions: true,
      extensionFactories: nativeMcp.factories,
      extensionsOverride: (result) => applyExtensionLoadPlan(result, extensionPlan),
    });
    await loader.reload();
    plan = extensionPlan;
  } catch (error) {
    // Isolate extension/MCP discovery failures so skills and prompt templates
    // remain available in the slash-command palette.
    resourceDiagnostics.push(`extension:error: ${error instanceof Error ? error.message : String(error)}`);
    loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
    });
    await loader.reload();
  }

  const commands: SlashCommandInfo[] = [];
  if (plan) {
    const seenExtensions = new Set<string>();
    const loaded = applyExtensionLoadPlan(loader.getExtensions(), plan);
    for (const extension of loaded.extensions) {
      for (const registered of extension.commands.values()) {
        const name = (registered as { invocationName?: string; name?: string }).invocationName ?? registered.name;
        if (!name || seenExtensions.has(name)) continue;
        seenExtensions.add(name);
        commands.push({
          name,
          description: registered.description,
          source: "extension",
          sourceInfo: (registered as { sourceInfo?: SlashCommandInfo["sourceInfo"] }).sourceInfo ?? extension.sourceInfo,
        });
      }
    }
  }
  const templates = loader.getPrompts().prompts;
  for (const template of templates) {
    commands.push({
      name: template.name,
      description: template.description,
      source: "prompt",
      sourceInfo: template.sourceInfo,
    });
  }
  const loadedSkills = loader.getSkills();
  for (const skill of loadedSkills.skills) {
    commands.push({
      name: `skill:${skill.name}`,
      description: skill.description,
      source: "skill",
      sourceInfo: skill.sourceInfo,
    });
  }
  resourceDiagnostics.push(...formatSkillDiagnostics(loadedSkills.diagnostics));
  const baseCatalog = createChatCommandCatalog(commands.map(item => {
    const template = item.source === "prompt" ? templates.find(candidate => candidate.name === item.name) : undefined;
    return {
      ...item,
      ...(template?.argumentHint ? { argumentHint: template.argumentHint } : {}),
      ...(template?.content !== undefined ? { usesTemplateArguments: templateUsesArguments(template.content) } : {}),
    };
  }));
  const catalog = resourceDiagnostics.length > 0
    ? { ...baseCatalog, diagnostics: [...baseCatalog.diagnostics, ...resourceDiagnostics] }
    : baseCatalog;
  return { commands, catalog };
}

/**
 * Load slash command metadata for an idle/unstarted session without creating an
 * AgentSession, emitting `session_start`, or spawning MCP stdio servers.
 */
export async function readColdSessionCommands(
  sessionId: string,
  runtimeProfile: AgentRuntimeProfile,
) {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) {
    throw new SessionRuntimeResolverError("SESSION_NOT_FOUND", `Session ${sessionId} not found.`);
  }
  await resolveSessionAgentRuntimeProfile(sessionId, runtimeProfile);
  const manager = SessionManager.open(filePath);
  const entries = manager.getEntries();
  if (isLegacyNotesSession(entries) || runtimeProfile === "device-control") {
    return { commands: [] as SlashCommandInfo[], catalog: createChatCommandCatalog([]) };
  }

  return readColdCommandsForCwd(manager.getCwd(), runtimeProfile);
}
