import { existsSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { RequestConsent } from "./contracts";
import { dshProgram, type DshCommand } from "./dsh-program";

export function dshLaunch(home: string, env = process.env) {
  const modules = env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA)
    ? join(env.LOCALAPPDATA, "Piora", "computer-use", "dsh-0.4.0-rc.1", "node_modules") : undefined;
  const local = modules && join(modules, "@deepseek-ai", "dsh", "lib", "bin.js");
  const localNode = modules && join(modules, "node-win-x64", "bin", "node.exe");
  const configured = env.PIORA_DSH_PATH?.trim();
  const installed = !configured && local && localNode && existsSync(local) && existsSync(localNode);
  const path = installed ? local : configured;
  const node = env.PIORA_DSH_NODE_PATH?.trim() || (installed ? localNode : undefined);
  if ((path && !isAbsolute(path)) || (node && !isAbsolute(node))) throw new Error("Use absolute paths for the DSH command and Node runtime.");
  const script = path && /\.[cm]?js$/i.test(path);
  return {
    command: script ? node || "node" : path || "dsh",
    args: [...(script ? [path] : []), "--profile", "cua-mcp"],
    // Never load a user's mutable profile, existing grants or workspace. The
    // stdio SDK inherits only its built-in safe subset of the parent environment.
    cwd: home,
    env: { DSH_HOME: home, DSH_CUA_CONSENT: "elicit", DSH_PERMISSION_MODE: "read-only" },
    stderr: "pipe" as const, maxBufferSize: 8 * 1024 * 1024,
  };
}

/** Only the active program can ask for a grant. Unknown forms fail closed. */
export async function dshElicit(
  params: ElicitRequest["params"], app: string | undefined, consent: RequestConsent, signal: AbortSignal,
): Promise<ElicitResult> {
  if (!app || signal.aborted || params.mode === "url") return { action: "decline" };
  const { properties, required } = params.requestedSchema;
  const field = properties.decision;
  if (Object.keys(properties).length !== 1 || required?.length !== 1 || required[0] !== "decision"
      || !field || field.type !== "string" || !("enum" in field)) return { action: "decline" };
  const decision = "Allow for this session";
  if (!field.enum.includes(decision) || !field.enum.includes("Deny")) return { action: "decline" };
  const approved = await consent(app, params.message, signal);
  if (signal.aborted) return { action: "cancel" };
  return approved ? { action: "accept", content: { decision } } : { action: "decline" };
}

type ActiveRequest = { app?: string; signal?: AbortSignal };
class DshProgramError extends Error {}

export class DshSession {
  private session?: { client: Client; home: string };
  private request?: ActiveRequest;
  private ready = false;

  constructor(private readonly consent: RequestConsent) {}
  connected() { return this.ready; }

  async connect(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.ready) return;
    if (this.session) throw new Error("DSH session unavailable. Close it before reconnecting.");
    const client = new Client({ name: "piora-computer", version: "1.0.0" }, { capabilities: { elicitation: { form: {} } } });
    const home = mkdtempSync(join(tmpdir(), "piora-dsh-"));
    this.session = { client, home };
    try {
      const transport = new StdioClientTransport(dshLaunch(home));
      transport.stderr?.on("data", () => {}); // Drain diagnostics, never expose profile content to a model.
      client.onclose = () => { if (this.session?.client === client) this.ready = false; };
      client.setRequestHandler(ElicitRequestSchema, async ({ params }, extra) => {
        const current = this.request;
        if (!current || this.session?.client !== client) return { action: "decline" as const };
        const result = await dshElicit(params, current.app, this.consent,
          current.signal ? AbortSignal.any([extra.signal, current.signal]) : extra.signal);
        return this.request === current && this.session?.client === client ? result : { action: "cancel" as const };
      });
      await client.connect(transport, { timeout: 120_000, signal });
      const { tools } = await client.listTools({}, { timeout: 30_000, signal });
      if (!["cua_get_api_reference", "cua_run_code", "cua_reset"].every(name => tools.some(tool => tool.name === name))) {
        throw new Error("The DSH profile has no working native Computer Use provider.");
      }
      const api = await client.callTool({ name: "cua_get_api_reference", arguments: {} }, undefined, { timeout: 30_000, signal });
      if (api.isError || !Array.isArray(api.content) || !api.content.some(block => block.type === "text" && block.text.includes("getScreenshot"))) {
        throw new Error("DSH does not advertise the window screenshot API.");
      }
      if (this.session?.client !== client) throw new Error("DSH session was closed.");
      this.ready = true;
    } catch (error) {
      if (this.session?.client === client) await this.close();
      signal?.throwIfAborted();
      throw new Error("Cannot start dsh --profile cua-mcp. Check the installed DeepSeek Harness version, Node runtime and PIORA_DSH_PATH. " +
        (error instanceof Error ? error.message : String(error)), { cause: error });
    }
  }

  async run(command: DshCommand, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.ready || !this.session) throw new Error("DSH is not connected.");
    if (this.request) throw new Error("Another DSH action is in progress.");
    const request = { app: command.kind === "list" ? undefined : command.appId, signal };
    this.request = request;
    try {
      const result = await this.session.client.callTool({ name: "cua_run_code", arguments: dshProgram(command) },
        undefined, { timeout: 130_000, signal });
      signal?.throwIfAborted();
      if (this.request !== request || !this.ready) throw new Error("DSH session closed during an operation.");
      if (!Array.isArray(result.content)) throw new Error("Missing DSH response.");
      const text = result.content.filter(block => block.type === "text").map(block => String(block.text)).join("\n");
      if (result.isError) throw new DshProgramError("DSH: " + text.split(/[\r\n]/, 1)[0].slice(0, 500));
      const images = result.content.filter(block => block.type === "image");
      return { text, images };
    } catch (error) {
      // A timeout may follow a successful dispatch. Never replay a program.
      if (this.request === request && !(error instanceof DshProgramError)) await this.close();
      throw error;
    } finally {
      if (this.request === request) this.request = undefined;
    }
  }

  async close() {
    const session = this.session;
    this.session = undefined;
    this.ready = false;
    this.request = undefined;
    if (!session) return;
    try { await session.client.close(); }
    finally {
      // The only deletion target is the unique directory just created by mkdtempSync.
      await rm(session.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
  }
}
