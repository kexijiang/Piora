import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool } from "@earendil-works/pi-ai";
import type { AgentSessionLike } from "../pi-types";
import {
  buildBashExitProbeCommand,
  buildPowerShellExitProbeCommand,
  detectBackgroundIntent,
  parseBashExitProbeMarker,
  parsePowerShellExitProbeMarker,
} from "./detector";
import { getBackgroundTaskManager } from "./manager";
import { runPreservableShell } from "./interrupt";
import { canPreserveCommand } from "./preservable-command";
import type { BackgroundTaskShell } from "./types";

const BG_TOOL_WRAPPED = Symbol.for("piora.background-tasks.tool-wrapped");
const BG_SCHEMA_WRAPPED = Symbol.for("piora.background-tasks.schema-wrapped");

function withBackgroundParameter(tool: Tool): Tool {
  const schema = tool.parameters as { properties?: Record<string, unknown> } | undefined;
  if (!schema?.properties?.command || schema.properties.run_in_background) return tool;
  return {
    ...tool,
    parameters: {
      ...schema,
      properties: {
        ...schema.properties,
        run_in_background: {
          type: "boolean",
          description:
            "Set to true to run a long-lived or background command asynchronously under Piora's background task monitor (tracks live output, exit status, and stop controls). Prefer this over raw `&` or `nohup` for dev servers, watchers, transcoding, or long builds.",
        },
        notify_on_exit: {
          type: "boolean",
          description: "With run_in_background, set true for a finite job whose result needs follow-up. End your turn without polling. Piora resumes this live chat with the exit status and output tail. Omit for servers and watchers.",
        },
      },
    },
  };
}

/**
 * Integrates background task execution & detached-process detection into
 * built-in `bash` and `powershell` tools while preserving `sourceInfo.source === "builtin"`.
 * Must be installed AFTER `installSessionEnvTools` so managed tasks and wrapped
 * detected tasks both inherit agent/workspace env overrides and secret redaction.
 */
export function installSessionBackgroundShells(
  inner: AgentSessionLike,
  sessionId: string,
  cwd: string,
  projectRoot?: string,
): void {
  const agent = inner.agent as AgentSessionLike["agent"] & {
    prepareRequest?: (request: { context: { messages: unknown[]; tools?: Tool[] } }, signal?: AbortSignal) => Promise<{ context?: { messages: unknown[]; tools?: Tool[] } } | undefined>;
    [BG_SCHEMA_WRAPPED]?: boolean;
  };
  const descriptionByToolCallId = new Map<string, string>();

  // 1. Project optional `run_in_background` onto built-in shell schemas in model requests.
  if (!agent[BG_SCHEMA_WRAPPED]) {
    agent[BG_SCHEMA_WRAPPED] = true;
    const previous = agent.prepareRequest?.bind(agent);
    agent.prepareRequest = async (request, signal) => {
      const prepared = (await previous?.(request, signal)) ?? undefined;
      const context = prepared?.context ?? request.context;
      if (!context.tools?.some((tool) => tool.name === "bash" || tool.name === "powershell")) {
        return prepared;
      }
      const shells = new Set(
        inner
          .getAllTools()
          .filter(
            ({ name, sourceInfo }) =>
              (name === "bash" || name === "powershell")
              && sourceInfo?.source === "builtin"
              && sourceInfo.path === `builtin:${name}`,
          )
          .map((tool) => tool.name),
      );
      if (!shells.size) return prepared;
      const messages = context.messages.map((message) => {
        const msg = message as { role?: string; toolsAdded?: Tool[] };
        if (msg.role !== "system" || !msg.toolsAdded?.some((tool) => shells.has(tool.name))) {
          return message;
        }
        return {
          ...msg,
          toolsAdded: msg.toolsAdded.map((tool) => (shells.has(tool.name) ? withBackgroundParameter(tool) : tool)),
        };
      });
      const tools = context.tools.map(tool => shells.has(tool.name) ? withBackgroundParameter(tool) : tool);
      return { ...prepared, context: { ...context, messages, tools } };
    };
  }

  // Capture human-readable description from `tool_execution_start` before `shell-call-description` strips it.
  if (typeof inner.subscribe === "function") {
    inner.subscribe((event) => {
      const ev = event as { type?: string; toolCallId?: string; toolName?: string; args?: Record<string, unknown> };
      if (ev.type === "tool_execution_start" && ev.toolCallId && (ev.toolName === "bash" || ev.toolName === "powershell")) {
        const desc = typeof ev.args?.description === "string" ? ev.args.description.trim() : "";
        if (desc) {
          descriptionByToolCallId.set(ev.toolCallId, desc);
          if (descriptionByToolCallId.size > 64) {
            const oldest = descriptionByToolCallId.keys().next().value;
            if (oldest) descriptionByToolCallId.delete(oldest);
          }
        }
      }
    });
  }

  // 2. Wrap built-in `bash` and `powershell` `.execute` in place.
  for (const info of inner.getAllTools()) {
    if (info.name !== "bash" && info.name !== "powershell") continue;
    if (info.sourceInfo?.source !== "builtin" || info.sourceInfo.path !== `builtin:${info.name}`) continue;
    const tool = inner.getToolDefinition?.(info.name) as {
      execute?: (toolCallId: string, params: Record<string, unknown>, ...rest: unknown[]) => Promise<unknown>;
      [BG_TOOL_WRAPPED]?: boolean;
    } | undefined;
    if (!tool || typeof tool.execute !== "function" || tool[BG_TOOL_WRAPPED]) continue;
    tool[BG_TOOL_WRAPPED] = true;
    const originalExecute = tool.execute.bind(tool);
    const shell = info.name as BackgroundTaskShell;

    tool.execute = async (toolCallId: string, params: Record<string, unknown>, ...rest: unknown[]) => {
      const command = typeof params?.command === "string" ? params.command : "";
      const description = descriptionByToolCallId.get(toolCallId);
      descriptionByToolCallId.delete(toolCallId);

      // Path A: Explicit managed background execution (`run_in_background: true`).
      if (params?.run_in_background === true && command.trim()) {
        const result = await getBackgroundTaskManager().startManagedBackgroundTask({
          sessionId,
          toolCallId,
          shell,
          command,
          description,
          cwd,
          projectRoot,
          shellPath: shell === "bash" ? inner.settingsManager?.getShellPath?.() : undefined,
          commandPrefix: shell === "bash" ? inner.settingsManager?.getShellCommandPrefix?.() : undefined,
        });
        if (result.completedFast) {
          const exitNote = result.exitCode !== 0 && result.exitCode !== null
            ? `\n\nCommand exited with code ${result.exitCode}`
            : "";
          const text = (result.output || "(no output)") + exitNote;
          if (result.exitCode !== 0 && result.exitCode !== null) {
            throw new Error(text);
          }
          return {
            content: [{ type: "text", text }],
            details: {},
          };
        }
        const notify = params.notify_on_exit === true && result.task.status === "running"
          && globalThis.__piSessions?.get(sessionId)?.watchBackgroundTask?.(inner, result.task.id);
        const preview = result.initialOutput.trim()
          ? `\n\nInitial output:\n${result.initialOutput.slice(-2_000)}`
          : "";
        return {
          content: [{
            type: "text",
            text: `Background task ${result.task.id} (PID ${result.task.pid}): ${result.task.status}. Live status, logs, and Stop controls are shown in Piora's background task monitor.\n`
              + (notify ? "This chat will resume on exit. End this turn without sleep or polling.\n" : "")
              + `Log file: ${result.task.logPath ?? "(unavailable)"}${preview}`,
          }],
          details: {
            backgroundTaskId: result.task.id,
            backgroundTaskPid: result.task.pid,
            backgroundTaskLogPath: result.task.logPath,
          },
        };
      }

      // Path B: Run normally unless the user explicitly hands off this live job.
      const [signal, update, context] = rest;
      if (signal instanceof AbortSignal && canPreserveCommand(command, shell)) {
        const toolCwd = (context as { cwd?: string } | undefined)?.cwd;
        return runPreservableShell({
          sessionId, toolCallId, shell, command, description, cwd: toolCwd || cwd, projectRoot,
        }, signal, update, (localSignal, onUpdate) =>
          originalExecute(toolCallId, params, localSignal, onUpdate, ...rest.slice(2)));
      }

      // Path C: Ad-hoc background launch detection (`nohup ... &`, `Start-Process`, etc.).
      if (!detectBackgroundIntent(command)) {
        return originalExecute(toolCallId, params, ...rest);
      }

      const markerPath = join(tmpdir(), `piora-bg-probe-${randomUUID()}.tmp`);
      const wrappedCommand = shell === "bash"
        ? buildBashExitProbeCommand(command, markerPath)
        : buildPowerShellExitProbeCommand(command, markerPath);
      const nextParams = { ...params, command: wrappedCommand };

      try {
        return await originalExecute(toolCallId, nextParams, ...rest);
      } finally {
        try {
          if (existsSync(markerPath)) {
            const raw = readFileSync(markerPath, "utf8");
            rmSync(markerPath, { force: true });
            const candidates = shell === "bash"
              ? parseBashExitProbeMarker(raw)
              : parsePowerShellExitProbeMarker(raw);
            if (candidates.length > 0) {
              await getBackgroundTaskManager().registerDetectedProcesses({
                sessionId,
                toolCallId,
                shell,
                command,
                description,
                cwd,
                candidates,
              });
            }
          }
        } catch {
          try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
        }
      }
    };
  }
}
