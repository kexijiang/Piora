import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { prepareSubagentModel } from "../../scripts/desktop-e2e/subagent-model-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "piora-member-runtime-"));
process.env.PIORA_ROOMS_ROOT = join(root, "rooms");
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PIORA_DESKTOP_USER_DATA = join(root, "profile");
process.env.PI_OFFLINE = "1";
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { createTeamAgentProfile } = await jiti.import("../team-agent-templates.ts");
const { getRegistry } = await jiti.import("../rpc/registry.ts");
const { cacheSessionPath } = await jiti.import("../session-reader.ts");
const { changeMemberModel } = await jiti.import("./member-model.ts");
const { effectiveProfile } = await jiti.import("../identities/room-links.ts");
const { managedTeamStartOptions } = await jiti.import("../team-agent-tools.ts");
const { POST } = await jiti.import("../../app/api/rooms/[id]/agents/[memberId]/context/route.ts");

test.after(() => { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });

function fixture() {
  const manager = SessionManager.create(root, join(root, "sessions"));
  const id = manager.getSessionId();
  const lead = "lead-" + id;
  const room = rooms.createRoom({ name: "Room", creator: { sessionId: lead, role: "coordinator" } });
  const profile = createTeamAgentProfile("worker", { name: "Ada" });
  const memberId = "member";
  rooms.addManagedRoomMember(room.id, { memberId, profile, requestedBy: lead,
    identity: { id: "agent", tone: "ocean", revision: 1, overrides: { specialty: "本群" } },
    binding: { sessionId: id, managedByPiora: true, cwd: root, projectRoot: root, boundAt: Date.now(), status: "ready" } });
  return { manager, id, target: { roomId: room.id, actor: lead, memberId, expectedRevision: profile.revision } };
}

test("DELETE waits until group-only sessions are archived, without removing the underlying transcript", async () => {
  const { DELETE } = await jiti.import("../../app/api/rooms/[id]/route.ts");
  const { readSessionFlags } = await jiti.import("../session-flags.ts");
  const { target, manager, id } = fixture();
  const entryId = manager.appendMessage({ role: "user", content: "preserved history", timestamp: Date.now() });
  manager.appendMessage({ role: "assistant", api: "openai-completions", provider: "demo", model: "demo",
    timestamp: Date.now(), content: [{ type: "text", text: "OK" }], stopReason: "stop" });
  const remove = actor => DELETE(new Request(`https://test.invalid/api/rooms/${target.roomId}?sessionId=${actor}`,
    { method: "DELETE" }), { params: Promise.resolve({ id: target.roomId }) });
  assert.equal((await remove(id)).status, 403);
  assert.equal(readSessionFlags()[id], undefined);
  const response = await remove(target.actor);
  assert.equal(response.status, 200);
  assert.equal(readSessionFlags()[id]?.archived, true);
  assert.equal(readSessionFlags()[target.actor], undefined);
  assert.throws(() => rooms.getRoom(target.roomId), /room not found/i);
  assert.equal(SessionManager.open(manager.getSessionFile()).getEntry(entryId).message.content, "preserved history");
});

test("room model changes enforce coordinator, visibility, idle and revision, and survive identity sync", async () => {
  const { target, id } = fixture();
  const raw = { mode: "pinned", provider: "demo", modelId: "review", thinkingLevel: "max" };
  const scope = async () => ({ visible: [{ provider: "demo", id: "review", reasoning: true }], thinkingLevelPins: {} });
  await assert.rejects(changeMemberModel({ ...target, actor: id }, raw, scope), { status: 403 });
  await assert.rejects(changeMemberModel(target, { ...raw, modelId: "hidden" }, scope), { status: 400 });
  await assert.rejects(changeMemberModel(target, raw, async () => {
    getRegistry().set(id, { isRunning: () => true });
    return scope();
  }), { status: 409 });
  let destroyed = false;
  getRegistry().set(id, { isRunning: () => false, destroy() { destroyed = true; getRegistry().delete(id); } });
  const updated = await changeMemberModel(target, raw, scope);
  const worker = updated.members.find(m => m.memberId === target.memberId);
  assert.equal(destroyed, true);
  assert.equal(worker.binding.status, "ready");
  assert.equal(worker.binding.sessionId, id);
  assert.deepEqual(worker.profile.modelPolicy, { ...raw, thinkingLevel: "high" });
  assert.deepEqual(managedTeamStartOptions(worker.profile).initialModel, { provider: "demo", modelId: "review" });
  assert.equal(managedTeamStartOptions(worker.profile).allowModelFallback, false);
  assert.equal(worker.identity.overrides.specialty, "本群");
  const person = { name: "Ada", specialty: "Global", model: { provider: "other", modelId: "new" } };
  const sync = member => effectiveProfile(person, member.identity.overrides, member.profile).modelPolicy;
  assert.deepEqual(sync(worker), worker.profile.modelPolicy);
  await assert.rejects(changeMemberModel(target, raw, scope), { status: 409 });
  const restored = await changeMemberModel({ ...target, expectedRevision: worker.profile.revision }, { mode: "session" });
  assert.deepEqual(sync(restored.members.find(m => m.memberId === target.memberId)), { mode: "session" });
  assert.equal(person.model.modelId, "new");
});

test("local room recovery persists a bounded checkpoint after HTTP 413, preserving raw history and allowing a new turn", async () => {
  const { manager, id, target } = fixture();
  const input = "x".repeat(397712);
  const userId = manager.appendMessage({ role: "user", content: input, timestamp: Date.now() });
  const failureId = manager.appendMessage({ role: "assistant", api: "openai-completions", provider: "demo", model: "demo",
    timestamp: Date.now(), content: [], stopReason: "error", errorMessage: "502: 上游 HTTP 413 Payload Too Large: input too long" });
  const file = manager.getSessionFile();
  cacheSessionPath(id, file);
  const context = { params: Promise.resolve({ id: target.roomId, memberId: target.memberId }) };
  const compact = (sessionId, mode = "local") => POST(new Request("https://test.invalid", { method: "POST",
    body: JSON.stringify({ sessionId, mode, expectedRevision: target.expectedRevision }) }), context);
  assert.equal((await compact(id)).status, 403);
  getRegistry().set(id, { isRunning: () => true });
  assert.equal((await compact(target.actor)).status, 409);
  assert.equal(SessionManager.open(file).getLeafId(), failureId);
  getRegistry().delete(id);
  const response = await compact(target.actor);
  assert.equal(response.status, 200, await response.text());
  const recovered = SessionManager.open(file);
  assert.equal(recovered.getEntry(userId).message.content, input);
  assert.equal(recovered.getEntry(failureId).message.stopReason, "error");
  const projection = recovered.buildSessionProjection().messages;
  assert.equal(projection.length, 1);
  assert.equal(projection[0].role, "compactionSummary");
  assert.ok(projection[0].summary.length < 1000);
  assert.doesNotMatch(projection[0].summary, /413/);
  assert.equal((await compact(target.actor)).status, 400);
  recovered.appendMessage({ role: "user", content: "继续", timestamp: Date.now() });
  assert.deepEqual(SessionManager.open(file).buildSessionProjection().messages.map(m => m.role), ["compactionSummary", "user"]);
});

test("a coordinator's model change applies to the same real SDK session on its very next local provider request", { timeout: 180000 }, async t => {
  const paths = { agent: process.env.PI_CODING_AGENT_DIR, profile: process.env.PIORA_DESKTOP_USER_DATA };
  const cleanup = [];
  const original = { ...process.env };
  let session, model;
  t.after(async () => {
    await session?.shutdownForFileMutation();
    for (const close of cleanup.reverse()) await close();
    if (model?.workspace) rmSync(model.workspace, { recursive: true, force: true, maxRetries: 3 });
    process.env = original;
  });
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[key];
  Object.assign(process.env, { NO_PROXY: "*", no_proxy: "*" });
  mkdirSync(paths.agent, { recursive: true });
  mkdirSync(paths.profile, { recursive: true });
  writeFileSync(join(paths.agent, "settings.json"), JSON.stringify({
    packages: [], extensions: [], skills: [], retry: { enabled: false }, compaction: { enabled: true, keepRecentTokens: 100 },
  }));
  model = await prepareSubagentModel({ paths, report: {}, registerCleanup: close => cleanup.push(close) });
  model.reply = () => ({ text: "OK" });
  const { resolveOrStartRpcSession } = await jiti.import("../session-runtime-resolver.ts");
  const { allowFileRoot } = await jiti.import("../allowed-roots.ts");
  const { persistLazySessionManager } = await jiti.import("../session-persistence.ts");
  const { target, manager, id } = fixture();
  allowFileRoot(root);
  manager.appendSessionInfo("Test member");
  cacheSessionPath(id, persistLazySessionManager(manager));
  ({ session } = await resolveOrStartRpcSession(id));
  assert.equal(session.inner.model.id, "subagent");
  const { POST: update } = await jiti.import("../../app/api/rooms/[id]/route.ts");
  const response = await update(new Request("https://test.invalid", { method: "POST", body: JSON.stringify({
    action: "update_member", sessionId: target.actor, memberId: target.memberId, expectedRevision: target.expectedRevision,
    modelPolicy: { mode: "pinned", provider: "desktop-subagent-fixture", modelId: "subagent-reader", thinkingLevel: "high" },
  }) }), { params: Promise.resolve({ id: target.roomId }) });
  assert.equal(response.status, 200, await response.text());
  assert.equal(session.isAlive(), false);
  ({ session } = await resolveOrStartRpcSession(id));
  assert.equal(session.sessionId, id);
  assert.equal(session.inner.model.id, "subagent-reader");
  assert.equal(session.inner.thinkingLevel, "off");
  async function turn(message) {
    let off;
    const done = new Promise((resolve, reject) => {
      off = session.onEvent(event => {
        if (event.type === "prompt_error") reject(new Error(event.errorMessage));
        if (event.type === "prompt_done") resolve();
      });
    });
    try { await Promise.all([session.send({ type: "prompt", source: "ui", message }), done]); }
    finally { off(); }
  }
  await turn("NEXT_MEMBER_TURN " + "A".repeat(3500));
  assert.ok(model.requests.some(r => r.model === "subagent-reader" && r.task.includes("NEXT_MEMBER_TURN")));
  // The most recent turn must exceed the retention target for the SDK to summarize the older one.
  await turn("Another member turn " + "B".repeat(90000));
  const compact = await POST(new Request("https://test.invalid", { method: "POST", body: JSON.stringify({
    sessionId: target.actor, mode: "model", expectedRevision: target.expectedRevision + 1,
  }) }), { params: Promise.resolve({ id: target.roomId, memberId: target.memberId }) });
  assert.equal(compact.status, 200, await compact.text());
  assert.ok(session.inner.sessionManager.getEntries().some(entry => entry.type === "compaction"));
  await turn("AFTER_COMPACT");
  assert.ok(model.requests.some(r => r.model === "subagent-reader" && r.task.includes("AFTER_COMPACT")));
  const shortened = await POST(new Request("https://test.invalid", { method: "POST", body: JSON.stringify({
    sessionId: target.actor, mode: "local", expectedRevision: target.expectedRevision + 1,
  }) }), { params: Promise.resolve({ id: target.roomId, memberId: target.memberId }) });
  assert.equal(shortened.status, 200, await shortened.text());
  assert.equal(session.isAlive(), false);
  ({ session } = await resolveOrStartRpcSession(id));
  await turn("AFTER_LOCAL_RECOVERY");
  assert.ok(model.requests.some(r => r.model === "subagent-reader" && r.task.includes("AFTER_LOCAL_RECOVERY")));
  assert.equal(session.inner.sessionManager.getEntries().filter(entry => entry.type === "compaction").length, 2);
});
