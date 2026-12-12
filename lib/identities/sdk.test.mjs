import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { prepareSubagentModel } from "../../scripts/desktop-e2e/subagent-model-fixture.mjs";

test("a real SDK turn uses personal memory, delegates to another identity and a temporary expert without their private chats", { timeout: 180000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-identities-sdk-"));
  const paths = { agent: join(root, "agent"), profile: join(root, "profile") };
  const original = { ...process.env };
  const cleanup = [];
  let session, fixture;
  t.after(async () => {
    await session?.shutdownForFileMutation();
    for (const close of cleanup.reverse()) await close();
    if (fixture?.workspace) await rm(fixture.workspace, { recursive: true, force: true, maxRetries: 3 });
    process.env = original;
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[key];
  Object.assign(process.env, { NO_PROXY: "*", no_proxy: "*", PI_OFFLINE: "1", PI_CODING_AGENT_DIR: paths.agent,
    PIORA_ROOMS_ROOT: join(root, "rooms"), PIORA_DESKTOP_USER_DATA: paths.profile });
  await Promise.all([mkdir(paths.agent), mkdir(paths.profile)]);
  await writeFile(join(paths.agent, "settings.json"), JSON.stringify({ packages: [], extensions: [], skills: [], retry: { enabled: false } }));
  fixture = await prepareSubagentModel({ paths, report: {}, registerCleanup: close => cleanup.push(close) });
  const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
  const { startRpcSession } = await jiti.import("../rpc-manager.ts");
  const { getSubagentRuntime } = await jiti.import("../subagent-runtime.ts");
  const { DEFAULT_SUBAGENT_SETTINGS, writeSubagentSettings } = await jiti.import("../subagent-settings.ts");
  const { saveIdentity, readDirectory } = await jiti.import("./store.ts");
  const { openDirect } = await jiti.import("./direct.ts");
  const { changeNote } = await jiti.import("./memory.ts");
  const { settingsForSession } = await jiti.import("./delegation.ts");
  const owner = saveIdentity({ name: "阿码", specialty: "Interface design", tone: "mint" });
  const reviewer = saveIdentity({ name: "Robin", specialty: "UX feedback", tone: "rose" });
  const space = { cwd: fixture.workspace, project: fixture.workspace.toLowerCase() };
  const parent = await openDirect(owner.id, space);
  const other = await openDirect(reviewer.id, space);
  const contact = "@Robin-" + reviewer.id.slice(0, 8);
  assert.equal(settingsForSession("unbound").enabled, false);
  assert.equal(settingsForSession(parent.id).enabled, true);
  for (const [identityId, direct, text] of [[owner.id, parent.id, "PARENT_PRIVATE_CONTEXT"], [reviewer.id, other.id, "REVIEW_PRIVATE_CONTEXT"]]) {
    changeNote({ identityId, direct }, { scope: "direct", text });
  }
  changeNote({ identityId: reviewer.id }, { scope: "identity", text: "Start with accessibility" });
  const observations = [];
  fixture.reply = (request, messages) => {
    observations.push({ ...request, all: JSON.stringify(messages) });
    if (request.task.includes("CHECK_INDEPENDENT") || request.task.includes("CHECK_EXPERT")) return { text: "CHECK_OK" };
    if (request.task.includes("WORK_TOGETHER") && messages.at(-1)?.role === "user") {
      return { calls: [contact, "expert:typography"].map((subagent_type, index) => ({
        name: "Agent", args: { subagent_type, description: "Review " + index, prompt: index ? "CHECK_EXPERT" : "CHECK_INDEPENDENT", run_in_background: true },
      })) };
    }
    return { text: "DONE" };
  };
  ({ session } = await startRpcSession(parent.id, parent.path, parent.cwd,
    { initialModel: { provider: "desktop-subagent-fixture", modelId: "subagent" } }));
  await session.waitUntilReady();
  const turn = async message => {
    let off;
    const finished = new Promise((resolve, reject) => {
      off = session.onEvent(event => {
        if (event.type === "prompt_error") reject(new Error(event.errorMessage));
        if (event.type === "prompt_done") resolve();
      });
    });
    try { await Promise.all([session.send({ type: "prompt", source: "ui", message }), finished]); }
    finally { off(); }
  };
  await turn("以后审查先列风险");
  const first = observations[0];
  assert.ok(first.tools.includes("Agent"), first.tools.join(", "));
  for (const marker of ["阿码", "PARENT_PRIVATE_CONTEXT", contact, "expert:"]) {
    assert.ok(first.systemPrompt.includes(marker), "system prompt missing " + marker);
  }
  assert.ok(!first.systemPrompt.includes("REVIEW_PRIVATE_CONTEXT"));
  assert.ok(readDirectory().notes.some(n => n.category === "review-order"));
  await turn("WORK_TOGETHER");
  const records = getSubagentRuntime(parent.id).list();
  assert.equal(records.length, 2, JSON.stringify(observations.map(r => r.task)));
  assert.ok(records.every(r => !r.background && r.status === "completed" && r.result === "CHECK_OK"), JSON.stringify(records));
  const children = observations.filter(r => r.task.includes("CHECK_"));
  assert.equal(children.length, 2);
  for (const child of children) {
    assert.doesNotMatch(child.all, /PARENT_PRIVATE_CONTEXT|REVIEW_PRIVATE_CONTEXT/);
    assert.ok(!child.tools.some(t => ["Agent", "piora_room", "SendMessage"].includes(t)));
  }
  assert.match(children.find(r => r.task.includes("CHECK_INDEPENDENT")).systemPrompt, /Start with accessibility/);
  assert.ok(observations.some(r => r.task.includes("WORK_TOGETHER") && r.systemPrompt.includes("先列风险")));
  assert.equal(getSubagentRuntime(other.id), undefined);
  writeSubagentSettings({ ...DEFAULT_SUBAGENT_SETTINGS, enabled: false });
  await turn("NO_TEAM");
  assert.ok(!observations.at(-1).tools.includes("Agent"));
  assert.doesNotMatch(observations.at(-1).systemPrompt, /@Robin-/);
  assert.deepEqual(fixture.failures, []);
});
