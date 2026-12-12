import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-collaborators-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PIORA_DESKTOP_USER_DATA = join(root, "desktop");
const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const { SubagentRuntime, bindSubagentRuntime } = await jiti.import("../subagent-runtime.ts");
const { recordAssignmentUsage } = await jiti.import("./assignments.ts");
const { DEFAULT_SUBAGENT_SETTINGS } = await jiti.import("../subagent-settings.ts");
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const request = prompt => ({ description: "复核", prompt, subagent_type: "expert:交互", run_in_background: true });
const room = id => ({ roomId: id, key: "room:" + id + ":1", messageId: "1" });
function member(t, scope, run, settings, ids = []) {
  const host = new SubagentRuntime(randomUUID(), root, { run, notify: assert.fail },
    () => ({ ...DEFAULT_SUBAGENT_SETTINGS, enabled: true, ...settings }));
  host.setCollaborators([], scope, ids);
  const release = bindSubagentRuntime(host);
  t.after(release);
  return { host, release };
}
test("same request is delivered once, including after a handoff or lost receipt", async t => {
  const scope = room("single");
  let started = 0;
  const { host, release } = member(t, scope, async (record, profile, _signal, progress) => {
    started++;
    assert.equal(profile.name, "expert:交互");
    assert.ok(profile.disallowedTools.includes("piora_room"));
    recordAssignmentUsage(record, { input: 48, output: 12 });
    recordAssignmentUsage(record, { input: 1, output: 2, cost: { total: 0.5 } });
    progress(63, 1);
    return "窄屏应换行";
  });
  const [first, repeat] = await Promise.all([host.launch(request("检查"), "a"), host.launch(request("检查 "), "b")]);
  assert.equal(first.status, "completed");
  assert.equal(first.background, false);
  assert.equal(first.agentId, repeat.agentId);
  assert.equal(first.assignmentUsage.turns, 2);
  assert.equal(first.assignmentUsage.costUsd, 0.5);
  assert.equal(first.assignmentUsage.unknownCost, true);
  await assert.rejects(host.launch(request("不同任务"), "a"), /already used/);
  const second = member(t, scope, assert.fail, { maxTokens: 60 }, [host.parentSessionId]).host;
  await assert.rejects(second.launch(request("检查"), "a"), /Another member/);
  release();
  await assert.rejects(second.launch(request("检查"), "c"), /Another member/);
  await assert.rejects(second.launch(request("另一项检查"), "d"), /budget/);
  assert.equal(started, 1);
  assert.equal(second.list().length, 0);
  const reloaded = new SubagentRuntime(host.parentSessionId, root, { run: assert.fail, notify: assert.fail },
    () => ({ ...DEFAULT_SUBAGENT_SETTINGS, enabled: true }));
  reloaded.setCollaborators([], scope);
  assert.equal((await reloaded.launch(request("检查"), "e")).agentId, first.agentId);
  reloaded.setCollaborators([], room("other"));
  await assert.rejects(reloaded.continue(first.agentId, "换个群继续"), /fresh assignment/);
  await reloaded.dispose();
});
test("cancel this assignment, discard its late result and keep the other room running", async t => {
  const gate = Promise.withResolvers();
  const settings = { maxConcurrency: 1 };
  const a = member(t, room("piora"), () => gate.promise, settings).host;
  const b = member(t, room("piora"), assert.fail, settings).host;
  const c = member(t, room("android"), () => gate.promise, settings).host;
  const controller = new AbortController();
  const first = a.launch(request("第一份"), "a", controller.signal);
  const other = c.launch(request("第一份"), "a");
  await assert.rejects(b.launch(request("另一份"), "b"), /concurrency/);
  assert.throws(() => c.get(a.list()[0].agentId), /does not belong/);
  controller.abort(new Error("stop"));
  gate.resolve("完成");
  assert.equal((await first).status, "cancelled");
  assert.equal((await first).result, "");
  assert.equal((await other).result, "完成");
});
test("combined usage stops concurrent reviewers and blocks fresh handoffs only in that job", async t => {
  const scope = room("combined"), settings = { maxTokens: 100 };
  const gate = Promise.withResolvers();
  const run = async (_record, _profile, _signal, progress) => {
    progress(50, 1);
    await gate.promise;
    return "late";
  };
  const a = member(t, scope, run, settings).host;
  const b = member(t, scope, run, settings).host;
  const tasks = [a.launch(request("a"), "1"), b.launch(request("b"), "1")];
  await Promise.resolve();
  gate.resolve();
  for (const record of await Promise.all(tasks)) {
    assert.equal(record.status, "failed");
    assert.match(record.error, /budget/);
    assert.equal(record.result, "");
  }
  await assert.rejects(a.launch(request("another"), "2"), /budget/);
  a.setCollaborators([], room("new"));
  assert.equal((await a.launch(request("a"), "1")).status, "completed");
});
