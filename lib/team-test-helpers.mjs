import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const soakSeed = process.env.PIORA_TEAM_TEST_SEED?.trim();
let deterministicUuidCounter = 0;

export function testUuid() {
  if (!soakSeed) return randomUUID();
  const hex = createHash("sha256")
    .update(`${soakSeed}:${deterministicUuidCounter++}`)
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export class FakeRouter {
  commands = [];
  cancelled = [];
  listeners = new Map();

  async dispatchSessionMessage(input) {
    const commandId = `cmd_${testUuid()}`;
    this.commands.push({ commandId, input });
    return { accepted: true, commandId, sessionId: input.targetSessionId, status: "queued" };
  }

  async cancelCommand(commandId) {
    this.cancelled.push(commandId);
    const command = this.commands.find((item) => item.commandId === commandId);
    return { accepted: true, sessionId: command?.input.targetSessionId ?? "", status: "cancelled", commandId };
  }

  subscribeEvents(sessionId, listener) {
    const set = this.listeners.get(sessionId) ?? new Set();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => set.delete(listener);
  }
}

export async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!await predicate()) {
    if (Date.now() >= deadline) assert.fail(`Timed out after ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function createTeamTestRoom(rooms, { name, creator, members = [], coordination = {} }) {
  const room = rooms.createRoom({ name, creator });
  for (const member of members) rooms.addRoomMember(room.id, member);
  return rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: creator.sessionId, ...coordination });
}

export function createTeamTestWorktrees(root, labels) {
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const git = (directory, args) => execFileSync("git", [
    "-C", directory, "-c", "user.name=Team fixture", "-c", "user.email=team-fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.autocrlf=false", ...args,
  ], { encoding: "utf8" }).trim();
  const commit = (directory, files) => {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(directory, path), content, "utf8");
    git(directory, ["add", "--", ...Object.keys(files)]);
    git(directory, ["commit", "--quiet", "-m", "Record worktree fixture"]);
    return git(directory, ["rev-parse", "HEAD"]);
  };
  git(cwd, ["init", "--quiet", "--initial-branch=main"]);
  commit(cwd, { "README.md": "# Team verification fixture\n" });
  const worktrees = Object.fromEntries(labels.map((label) => {
    const worktree = join(root, label);
    const branch = `team-fixture-${label}`;
    git(cwd, ["worktree", "add", "--quiet", "-b", branch, worktree]);
    return [label, { cwd: worktree, worktreeBranch: branch, projectRoot: cwd }];
  }));
  return { cwd, worktrees, commit, verify: (directory) => git(directory, ["diff", "--check"]) };
}

export async function loadTeamTestRuntime(hooks, label) {
  const root = mkdtempSync(join(tmpdir(), `piora-team-${label}-`));
  const previous = { PIORA_ROOMS_ROOT: process.env.PIORA_ROOMS_ROOT, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
  process.env.PIORA_ROOMS_ROOT = root;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "..") } });
  const rooms = await jiti.import("./room-store.ts");
  const stores = await jiti.import("./team-run-store.ts");
  const coordinator = await jiti.import("./team-coordinator-service.ts");
  const prompts = await jiti.import("./prompt-run-registry.ts");
  const contexts = await jiti.import("./team-prompt-context.ts");
  const tools = await jiti.import("./team-tool-service.ts");
  hooks.after(() => {
    coordinator.resetTeamCoordinatorForTests();
    stores.resetTeamRunStoreForTests();
    contexts.resetTeamPromptContextsForTests();
    prompts.resetPromptRunRegistryForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, jiti, rooms, stores, coordinator, prompts, contexts, tools };
}

export async function startTeamTestRun(runtime, roomOptions, { router = new FakeRouter(), now, objective = "Deliver a verified result" } = {}) {
  const { rooms, root, stores, coordinator } = runtime;
  const room = createTeamTestRoom(rooms, roomOptions);
  const store = new stores.TeamRunStore({ roomsRoot: root, now, uuid: testUuid });
  const service = new coordinator.TeamCoordinatorService({ store, router, uuid: testUuid, now });
  coordinator.resetTeamCoordinatorForTests();
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  const run = await service.createRun({
    roomId: room.id, coordinatorMemberId: room.coordination.coordinatorMemberId, objective, createdBy: { kind: "user", id: "test-user" },
  });
  return { room, store, service, run, router, latest: () => store.getTeamRun(room.id, run.id) };
}

export async function withTeamTestPrompt(runtime, service, command, perform, now = Date.now) {
  assert.ok(command, "A Team command must be dispatched before a test agent can act");
  const context = command.input.teamExecution;
  const sessionId = command.input.targetSessionId;
  const prompt = runtime.prompts.beginPromptRun(sessionId);
  try {
    await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId, commandId: command.commandId, runId: prompt.runId, timestamp: now() });
    runtime.contexts.bindTeamPromptContext(prompt, context);
    return await perform(sessionId, context);
  } finally {
    await runtime.prompts.finishPromptRun(prompt, "idle");
  }
}
