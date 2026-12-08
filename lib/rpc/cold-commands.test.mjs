import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": repoRoot },
});

const { readColdCommandsForCwd } = await jiti.import("./cold-commands.ts");
const { GET } = await jiti.import("../../app/api/agent/commands/route.ts");
const { createChatCommandCatalog } = await jiti.import("../chat-command-input.ts");
const { applySkillsPromptBudget, DEFAULT_PROMPT_BUDGET_CONFIG } = await jiti.import("../prompt-runtime/budget.ts");

function writeSkill(rootDir, relativeSkillDir, name, description) {
  const dir = path.join(rootDir, relativeSkillDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
    "utf8",
  );
}

test("readColdCommandsForCwd and GET /api/agent/commands discover skills without creating sessions and keep stable revisions", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "piora-cold-commands-"));
  const agentDir = path.join(base, "agent");
  const allowedProject = path.join(base, "allowed-project");
  const deniedProject = path.join(base, "denied-project");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(allowedProject, { recursive: true });
  fs.mkdirSync(deniedProject, { recursive: true });

  const longUserDescription = "User level skill description with extensive troubleshooting steps. ".repeat(8);
  const longProjectDescription = "Project level skill description with detailed repo conventions. ".repeat(8);
  assert.ok(longUserDescription.length > DEFAULT_PROMPT_BUDGET_CONFIG.skillDescriptionMaxChars);

  writeSkill(agentDir, path.join("skills", "user-long-skill"), "user-long-skill", longUserDescription);
  writeSkill(allowedProject, path.join(".agents", "skills", "project-only-skill"), "project-only-skill", longProjectDescription);

  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousRuntimeProfile = process.env.PIORA_RUNTIME_PROFILE;
  const previousAllowedCache = globalThis.__piAllowedRootsCache;
  const previousAdditionalRoots = globalThis.__piAdditionalAllowedRoots;

  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PIORA_RUNTIME_PROFILE;
  globalThis.__piAdditionalAllowedRoots = new Set();
  globalThis.__piAllowedRootsCache = {
    roots: new Set([allowedProject.replace(/\\/g, "/")]),
    expiresAt: Date.now() + 60_000,
  };

  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousRuntimeProfile === undefined) delete process.env.PIORA_RUNTIME_PROFILE;
    else process.env.PIORA_RUNTIME_PROFILE = previousRuntimeProfile;
    globalThis.__piAllowedRootsCache = previousAllowedCache;
    globalThis.__piAdditionalAllowedRoots = previousAdditionalRoots;
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  });

  // 1. Direct cold helper discovers user + project skills and respects device-control profile.
  const direct = await readColdCommandsForCwd(allowedProject, "normal");
  const directNames = direct.commands.map((command) => command.name);
  assert.ok(directNames.includes("skill:user-long-skill"), `missing user skill: ${JSON.stringify(directNames)}`);
  assert.ok(directNames.includes("skill:project-only-skill"), `missing project skill: ${JSON.stringify(directNames)}`);

  // Simulate live AgentSession applying prompt-budget truncation to skill descriptions.
  const skillCommands = direct.commands.filter((command) => command.source === "skill");
  const budgetedSkills = applySkillsPromptBudget(
    {
      skills: skillCommands.map((command) => ({
        name: command.name.replace(/^skill:/, ""),
        description: command.description ?? "",
        sourceInfo: command.sourceInfo,
      })),
      diagnostics: [],
    },
    DEFAULT_PROMPT_BUDGET_CONFIG,
  );
  assert.ok(budgetedSkills.report.truncatedDescriptions.includes("user-long-skill"));
  const simulatedLiveCatalog = createChatCommandCatalog([
    ...direct.commands.filter((command) => command.source !== "skill"),
    ...budgetedSkills.skills.map((skill) => ({
      name: `skill:${skill.name}`,
      description: skill.description,
      source: "skill",
      sourceInfo: skill.sourceInfo,
    })),
  ]);
  assert.equal(direct.catalog.revision, simulatedLiveCatalog.revision);

  const deviceControl = await readColdCommandsForCwd(allowedProject, "device-control");
  assert.deepEqual(deviceControl.commands, []);

  // 2. GET /api/agent/commands without cwd uses projectless workspace and returns user skills.
  const projectlessResponse = await GET(new Request("http://localhost:30141/api/agent/commands"));
  assert.equal(projectlessResponse.status, 200);
  const projectlessPayload = await projectlessResponse.json();
  assert.equal(projectlessPayload.success, true);
  assert.ok(projectlessPayload.data.commands.some((command) => command.name === "skill:user-long-skill"));
  assert.equal(projectlessPayload.data.commands.some((command) => command.name === "skill:project-only-skill"), false);

  // 3. GET /api/agent/commands?cwd=<allowed> returns both user and project skills.
  const projectResponse = await GET(
    new Request(`http://localhost:30141/api/agent/commands?cwd=${encodeURIComponent(allowedProject)}`),
  );
  assert.equal(projectResponse.status, 200);
  const projectPayload = await projectResponse.json();
  assert.equal(projectPayload.data.catalog.revision, direct.catalog.revision);
  assert.ok(projectPayload.data.commands.some((command) => command.name === "skill:user-long-skill"));
  assert.ok(projectPayload.data.commands.some((command) => command.name === "skill:project-only-skill"));

  // 4. Unauthorized and missing directories are rejected by the allowed-root gate.
  const deniedResponse = await GET(
    new Request(`http://localhost:30141/api/agent/commands?cwd=${encodeURIComponent(deniedProject)}`),
  );
  assert.equal(deniedResponse.status, 403);
  assert.equal((await deniedResponse.json()).code, "access_denied");

  const missingResponse = await GET(
    new Request(`http://localhost:30141/api/agent/commands?cwd=${encodeURIComponent(path.join(base, "does-not-exist"))}`),
  );
  assert.equal(missingResponse.status, 400);
  assert.equal((await missingResponse.json()).code, "invalid_cwd");

  // 5. Cold command discovery must never create session files on disk.
  const sessionsDir = path.join(agentDir, "sessions");
  assert.equal(fs.existsSync(sessionsDir), false, "read-only command discovery must not create a sessions directory");
});
