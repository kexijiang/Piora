import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Tool } from "@earendil-works/pi-ai";
import type { Locale } from "../i18n/types";
import { getActivePromptLocale } from "../prompt-run-registry.ts";

function describeShellCall(tool: Tool, locale?: Locale): Tool {
  const schema = tool.parameters as { properties?: Record<string, unknown> };
  if (!schema.properties?.command || schema.properties.description) return tool;
  const language = locale === "zh-CN" ? "Simplified Chinese (zh-CN), e.g. '解压附件 reports.zip'"
    : locale === "en" ? "English, e.g. 'Extract reports.zip'"
      : "the conversation's language, e.g. '解压附件 reports.zip'";
  return {
    ...tool,
    parameters: {
      ...schema,
      properties: {
        description: {
          type: "string",
          description: `Give a short, user-facing action and target in ${language}. Describe what this command does, without reasoning, execution status, secrets, or raw command text.`,
        },
        ...schema.properties,
      },
    },
  };
}

function executionArguments(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args) || !("description" in args)) return args;
  const input = { ...args };
  delete input.description;
  return input;
}

/** Pi declares tools in system messages, separately from the executable tools.
 * Project only this request so shared schemas and persisted declarations stay intact.
 * The raw assistant call keeps its label. Validation, approval and shell execution
 * receive the original argument contract, even if the label is malformed. */
export function installShellCallDescriptions(session: Pick<AgentSession, "agent" | "getAllTools" | "sessionId">): void {
  const { agent } = session;
  const previous = agent.prepareRequest?.bind(agent);
  agent.prepareRequest = async (request, signal) => {
    const prepared = (await previous?.(request, signal)) ?? undefined;
    const context = prepared?.context ?? request.context;
    if (!context.tools?.some(tool => tool.name === "bash" || tool.name === "powershell")) return prepared;
    const shells = new Set(session.getAllTools()
      .filter(({ name, sourceInfo }) => (name === "bash" || name === "powershell")
        && sourceInfo.source === "builtin" && sourceInfo.path === `builtin:${name}`)
      .map(tool => tool.name));
    if (!shells.size) return prepared;

    // The same session may serve a later submission in a different UI language.
    const locale = getActivePromptLocale(session.sessionId);
    const messages = context.messages.map(message => {
      if (message.role !== "system" || !message.toolsAdded?.some(tool => shells.has(tool.name))) return message;
      return {
        ...message,
        toolsAdded: message.toolsAdded.map(tool => shells.has(tool.name) ? describeShellCall(tool, locale) : tool),
      };
    });
    const tools = context.tools.map(tool => !shells.has(tool.name) ? tool : {
      ...tool,
      prepareArguments(args: unknown) {
        const input = executionArguments(args);
        return tool.prepareArguments ? tool.prepareArguments(input) : input;
      },
    });
    return { ...prepared, context: { ...context, messages, tools } };
  };
}
