import { createHash } from "node:crypto";
import { lstat, open, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createReadTool, createWriteTool } from "@earendil-works/pi-coding-agent";
import type { AgentSessionWrapper } from "../rpc/session-wrapper";
import { historyBranchKey, historyPath } from "../session-history";
import { readLaboratorySettings } from "../laboratory-settings";
import type { SessionEntry } from "../types";
import { validInputs, type CardValues } from "./card";
import { cardBlocks, snapshot } from "./snapshot";

type Operation = "save" | "refresh" | "verify";
interface Command { operation: Operation; id: string; source: string; values: CardValues; branch: string }
type Outcome = { status: "saved" | "verified"; path: string } | { status: "preview"; values: CardValues }
  | { status: "blocked" | "stale" | "invalid" | "failed" | "missing" | "conflict" | "uncertain" };

export function parseCommand(raw: unknown): Command | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).length !== 5 || !["save", "refresh", "verify"].includes(String(value.operation))
    || typeof value.operation !== "string" || typeof value.id !== "string" || value.id.length > 256
    || typeof value.branch !== "string" || value.branch.length > 128
    || typeof value.source !== "string" || value.source.length > 12000 || !Object.hasOwn(value, "values")) return null;
  return raw as Command;
}

function resolveCard(session: AgentSessionWrapper, command: Command, leaf: string) {
  const entries = session.inner.sessionManager.getEntries() as unknown as SessionEntry[];
  if (historyBranchKey(entries, leaf) !== command.branch) return;
  const active = historyPath(entries, leaf);
  const candidates = active.filter(entry => entry.type === "message" && entry.message.role === "assistant"
    && command.id.startsWith(session.sessionId + ":" + entry.message.timestamp + ":"));
  if (candidates.length !== 1) return;
  const block = [...cardBlocks(candidates[0], session.sessionId)].find(item => item.id === command.id);
  if (!block || block.source !== command.source ||
      !block.card.actions?.includes(command.operation === "verify" ? "save" : command.operation)) return;
  return block.card;
}

async function readBounded(path: string) {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > 48_000) throw new Error("Invalid input file");
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink !== 1 || stat.size > 48_000) throw new Error("File changed");
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) throw new Error("File changed");
    return buffer.subarray(0, bytesRead);
  } finally { await file.close(); }
}

async function readData(cwd: string, path: string, id: string, signal: AbortSignal) {
  const tool = createReadTool(cwd, { operations: {
    access: async () => {}, detectImageMimeType: async () => null,
    readFile: async target => {
      if (target !== join(cwd, path)) throw new Error("Invalid target");
      return readBounded(target);
    },
  } });
  const result = await tool.execute(id, { path }, signal);
  const data = result.content[0];
  if (data?.type !== "text" || result.details?.truncation?.truncated) throw new Error("Invalid input");
  return JSON.parse(data.text);
}

export async function performCardAction(session: AgentSessionWrapper, command: Command, signal: AbortSignal): Promise<Outcome> {
  const leaf = session.inner.sessionManager.getLeafId();
  const enabled = () => !signal.aborted && session.runtimeProfile === "normal" && !session.isSubagentSession()
    && !session.isSideConversation() && session.isAlive() && !session.isRunning() && readLaboratorySettings().intelligentUiEnabled;
  if (!enabled() || !leaf) return { status: "blocked" };
  const card = resolveCard(session, command, leaf);
  if (!card) return { status: "stale" };
  if (!validInputs(card, command.values)) return { status: "invalid" };
  const { operation, values } = command;
  const data = snapshot(card, values);
  if (operation !== "refresh" && data.results.some(row => row.value === null)) return { status: "invalid" };
  const content = JSON.stringify(data, null, 2) + "\n";
  // The target also serves as a durable idempotency key across reconnects and process restarts.
  const digest = createHash("sha256").update(JSON.stringify([command.id, command.branch, command.source, content])).digest("hex");
  const path = operation === "refresh" ? "piora-input.json" : "piora-card-" + digest.slice(0, 24) + ".json";
  const cwd = await realpath(session.cwd);
  const write = operation === "save";
  const args = write ? { path, content } : { path };
  let started = false;
  try {
    const result = await session.withWorkspaceTool<Outcome>(write ? "write" : "read", args, signal, async id => {
      const current = () => enabled() && session.inner.sessionManager.getLeafId() === leaf;
      if (await realpath(session.cwd) !== cwd || !current() || !resolveCard(session, command, leaf)) return { status: "stale" };
      if (write) {
        const tool = createWriteTool(cwd, { operations: {
          mkdir: async () => {},
          writeFile: async (target, text) => {
            if (target !== join(cwd, path) || text !== content || !current()) throw new Error("Invalid target");
            started = true;
            await writeFile(target, text, { flag: "wx", mode: 0o600 });
          },
        } });
        await tool.execute(id, args as { path: string; content: string }, signal);
        return { status: "saved", path };
      }
      const incoming = await readData(cwd, path, id, signal);
      if (!current()) return { status: "stale" };
      if (operation === "verify") return JSON.stringify(incoming) === JSON.stringify(data)
        ? { status: "verified", path } : { status: "conflict" };
      if (!validInputs(card, incoming)) throw new Error("Invalid inputs");
      return { status: "preview", values: incoming };
    });
    return result ?? { status: "blocked" };
  } catch (error) {
    if (started) return { status: "uncertain" };
    if (operation === "verify" && (error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "failed" };
  }
}
