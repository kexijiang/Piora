import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { provisionTeamAgentSession, resolveProvisionableTeamAgentProfile } = await jiti.import("./team-agent-provisioner.ts");
const { configureTeamAgentTools } = await jiti.import("./team-agent-tools.ts");
const { createRoomChatProfile, createTeamAgentProfile } = await jiti.import("./team-agent-templates.ts");

test("chat member defaults do not provision worktrees or impose predefined jobs", () => {
  for (const role of ["coordinator", "planner", "worker", "reviewer", "participant"]) {
    const profile = createRoomChatProfile({ role, name: "自定义成员", roleDescription: undefined });
    assert.equal(profile.workspacePolicy.mode, "shared");
    assert.equal(profile.roleDescription, "");
    assert.equal(profile.systemPrompt, "");
    assert.equal(profile.toolPolicy.mode, "inherit");
  }
});

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Piora tests",
      GIT_AUTHOR_EMAIL: "tests@example.invalid",
      GIT_COMMITTER_NAME: "Piora tests",
      GIT_COMMITTER_EMAIL: "tests@example.invalid",
    },
  });
}

function room(projectRoot) {
  return {
    projectRoot,
    members: [],
    coordination: { coordinatorMemberId: "missing" },
    workspace: { path: projectRoot },
  };
}

test("managed coordinator and worker retain inherited tools and enable group collaboration", async () => {
  for (const role of ["coordinator", "worker"]) {
    let command;
    await configureTeamAgentTools({ inner: { getActiveToolNames: () => ["read", "write", "bash"] }, async send(value) { command = value; } }, createTeamAgentProfile(role));
    assert.deepEqual(command.toolNames, ["read", "write", "bash", "piora_room"]);
    assert.equal(command.limitToProject, true);
  }
  let command;
  await configureTeamAgentTools({ inner: { getActiveToolNames: () => ["write"] }, async send(value) { command = value; } }, createTeamAgentProfile("reviewer"));
  assert.ok(command.toolNames.includes("piora_room"));
  assert.ok(!command.toolNames.includes("write"));
  assert.equal(command.limitToProject, true);

  let readOnlyCommand;
  const readOnlyInherited = createTeamAgentProfile("worker", {
    toolPolicy: { mode: "inherit" },
    workspacePolicy: { mode: "read_only", integration: "artifact_only" },
  });
  await configureTeamAgentTools(
    { inner: { getActiveToolNames: () => ["read", "grep", "write", "edit", "bash", "powershell"] }, async send(value) { readOnlyCommand = value; } },
    readOnlyInherited,
  );
  assert.deepEqual(readOnlyCommand.toolNames, ["read", "grep", "piora_room"]);
});

test("managed cold restore preserves an empty skill allowlist and enforces read-only tool selection", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "piora-managed-cold-"));
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  const previousRooms = process.env.PIORA_ROOMS_ROOT;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.PIORA_ROOMS_ROOT = join(root, "rooms");
  const rpc = await jiti.import("./rpc-manager.ts");
  const rooms = await jiti.import("./room-store.ts");
  const { resolveOrStartRpcSession } = await jiti.import("./session-runtime-resolver.ts");
  const ids = [];
  t.after(() => {
    for (const id of ids) rpc.getRpcSession(id)?.destroy();
    if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgent;
    if (previousRooms === undefined) delete process.env.PIORA_ROOMS_ROOT;
    else process.env.PIORA_ROOMS_ROOT = previousRooms;
    rmSync(root, { recursive: true, force: true });
  });
  const skill = join(root, "agent", "skills", "review-notes");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: review-notes\ndescription: Review test skill\n---\nFixture only.\n");
  const room = rooms.createRoom({ name: "冷启动验证", creator: { sessionId: "coordinator-fixture", name: "协调者", cwd: root } });
  const profile = createRoomChatProfile({
    role: "participant",
    name: "只读成员",
    workspacePolicy: { mode: "read_only", integration: "artifact_only" },
    skillPolicy: { mode: "allowlist", skillNames: [] },
    toolPolicy: { mode: "allowlist", toolNames: ["read", "write", "powershell"] },
  });
  const binding = await provisionTeamAgentSession(room, profile, "read-only-fixture");
  ids.push(binding.sessionId);
  rooms.addManagedRoomMember(room.id, { profile, binding, memberId: "read-only-fixture", requestedBy: room.members[0].binding.sessionId });
  const warm = rpc.getRpcSession(binding.sessionId);
  assert.deepEqual(warm.inner.resourceLoader.getSkills().skills, []);
  warm.destroy();
  const cold = (await resolveOrStartRpcSession(binding.sessionId)).session;
  assert.notEqual(cold, warm);
  assert.deepEqual(cold.inner.resourceLoader.getSkills().skills, []);
  assert.ok(cold.inner.getActiveToolNames().includes("read"));
  assert.equal(cold.isToolAllowedByCapability("write"), false);
  const guard = await cold.inner.extensionRunner.emitToolCall({ type: "tool_call", toolName: "write", toolCallId: "fixture-check", input: {} });
  assert.equal(guard.block, true);
  await cold.send({ type: "set_team_tools", toolNames: ["read", "write", "powershell"] });
  assert.deepEqual([...cold.inner.getActiveToolNames()].sort(), ["piora_room", "read"]);
  const ordinary = await rpc.startRpcSession("ordinary-skill-fixture", "", root);
  ids.push(ordinary.realSessionId);
  assert.ok(ordinary.session.inner.resourceLoader.getSkills().skills.some(item => item.name === "review-notes"));
});

test("managed agents fall back to a shared workspace when Git HEAD is unborn", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "piora-team-unborn-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--initial-branch=main");

  const requested = createTeamAgentProfile("worker");
  assert.equal(requested.workspacePolicy.mode, "dedicated_worktree");
  const resolved = await resolveProvisionableTeamAgentProfile(room(root), requested);
  assert.equal(resolved.workspacePolicy.mode, "shared");
  assert.equal(resolved.workspacePolicy.integration, "artifact_only");
});

test("managed agents keep dedicated worktrees when the repository has a commit", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "piora-team-committed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--initial-branch=main");
  writeFileSync(join(root, "README.md"), "committed\n", "utf8");
  git(root, "add", "README.md");
  git(root, "commit", "-m", "initial");

  const requested = createTeamAgentProfile("reviewer");
  const resolved = await resolveProvisionableTeamAgentProfile(room(root), requested);
  assert.equal(resolved.workspacePolicy.mode, "dedicated_worktree");
});

test("managed agents also fall back for ordinary non-Git folders", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "piora-team-folder-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resolved = await resolveProvisionableTeamAgentProfile(
    room(root),
    createTeamAgentProfile("worker"),
  );
  assert.equal(resolved.workspacePolicy.mode, "shared");
});
