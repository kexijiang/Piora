import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-people-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PIORA_DESKTOP_USER_DATA = join(root, "desktop");
process.env.PIORA_ROOMS_ROOT = join(root, "rooms");
const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const { createManagedRoom } = await jiti.import("../room-creation.ts");
const { getRoom } = await jiti.import("../room-store.ts");
const { resetTeamRunStoreForTests } = await jiti.import("../team-run-store.ts");
const { closeReadWorkers } = await jiti.import("../read-worker.ts");
const { saveIdentity, readDirectory, selectIdentities, directoryFile, parseOverrides, archiveIdentity } = await jiti.import("./store.ts");
const { openDirect } = await jiti.import("./direct.ts");
const { identityContext } = await jiti.import("./context.ts");
const { applyLinks } = await jiti.import("./room-links.ts");
const { changeNote, learnFromDirect, learnInRoom, memoryPrompt, visibleNotes, projectKey, extractLesson } = await jiti.import("./memory.ts");
const { GET, POST } = await jiti.import("../../app/api/identities/route.ts");
test.after(async () => { await closeReadWorkers(); resetTeamRunStoreForTests(); rmSync(root, { force: true, recursive: true, maxRetries: 5 }); });

const post = async (action, input) => POST(new Request("http://localhost/api/identities", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...input }),
}));
const assertConflict = e => e.status === 409;
const draft = (name, rest = {}) => ({ name, tone: "iris", specialty: "复核", ...rest });

test("browsing is side-effect free and concurrent starter, profile, archive and restore requests use stable identities", async () => {
  assert.deepEqual((await GET().json()).identities, []);
  assert.equal(existsSync(directoryFile()), false);
  assert.throws(() => selectIdentities(["starter:engineer", "starter:engineer"], true));
  assert.equal(readDirectory().identities.length, 0);
  const [a] = selectIdentities(["starter:engineer"], true);
  const [b] = selectIdentities(["starter:engineer"], false);
  assert.deepEqual(a, b);
  assert.throws(() => selectIdentities([a.id, "starter:engineer"], true));
  assert.throws(() => parseOverrides({ name: "multi\nline" }));
  const updated = saveIdentity(draft("小甲"), a.id, 1);
  assert.throws(() => saveIdentity(draft("旧名字"), a.id, 1), assertConflict);
  const archived = archiveIdentity(a.id, updated.revision, true);
  assert.throws(() => selectIdentities(["starter:engineer"], true));
  assert.equal(archiveIdentity(a.id, archived.revision, false).name, "小甲");
  assert.equal(readDirectory().identities.length, 1);
  assert.equal((await post("save", { profile: draft("") })).status, 400);
  assert.equal((await post("save", { profile: draft("小乙") })).status, 200);
  const forbidden = await post("direct", { cwd: join(root, "not-allowed"), key: a.id });
  assert.equal(forbidden.status, 403, await forbidden.text());
});

test("private sessions resume per project, start separately before their first message, and support a new conversation", async () => {
  const { readToolPermission, writeDefaultToolPermission } = await jiti.import("../tool-permission-store.ts");
  const { directNotesContext } = await jiti.import("./direct.ts");
  writeDefaultToolPermission("review");
  const first = saveIdentity(draft("Alex")), second = saveIdentity(draft("Alex"));
  const a = { cwd: root, project: projectKey(root) };
  const other = join(root, "other"); mkdirSync(other);
  const b = { cwd: other, project: projectKey(other) };
  const [p, again] = await Promise.all([openDirect(first.id, a), openDirect(first.id, a)]);
  assert.equal(again.id, p.id);
  assert.deepEqual(readToolPermission(p.id), { mode: "review", revision: 1 });
  assert.ok(existsSync(p.path));
  const otherPerson = await openDirect(second.id, a);
  const otherProject = await openDirect(first.id, b);
  const fresh = await openDirect(first.id, a, true);
  assert.equal(new Set([p.id, otherPerson.id, otherProject.id, fresh.id]).size, 4);
  assert.equal((await openDirect(first.id, a)).id, fresh.id);
  assert.equal((await openDirect(first.id, b)).id, otherProject.id);
  assert.equal(directNotesContext(first.id, a.project, p.id).direct, p.id);
  const sibling = { ...a, cwd: other };
  const siblingChat = await openDirect(first.id, sibling);
  assert.notEqual(siblingChat.id, fresh.id);
  assert.equal((await openDirect(first.id, a)).id, fresh.id);
  assert.equal((await openDirect(first.id, sibling)).id, siblingChat.id);
  assert.equal(directNotesContext(first.id, a.project).direct, undefined);
  assert.throws(() => directNotesContext(first.id, a.project, siblingChat.id, a.cwd), e => e.status === 403);
  assert.throws(() => directNotesContext(first.id, a.project, otherPerson.id), e => e.status === 403);
  assert.throws(() => directNotesContext(first.id, a.project, otherProject.id), e => e.status === 403);
  assert.equal(identityContext("unknown"), undefined);
  const firstResponse = await post("direct", { key: "starter:research" });
  const secondResponse = await post("direct", { key: "starter:research" });
  assert.equal(firstResponse.status, 200);
  assert.equal((await firstResponse.json()).session.id, (await secondResponse.json()).session.id);
  const { provisionTeamAgentSession } = await jiti.import("../team-agent-provisioner.ts");
  const { effectiveProfile } = await jiti.import("./room-links.ts");
  const profile = effectiveProfile(first);
  const binding = await provisionTeamAgentSession({
    name: "项目讨论", projectRoot: root, coordination: { coordinatorMemberId: "lead" },
    members: [{ memberId: "lead", profile, binding: { cwd: other, projectRoot: root } }],
  }, profile, randomUUID(), true);
  assert.equal(binding.cwd, other);
  assert.equal(binding.projectRoot, root);
});

test("a partial roster resumes safely; identity defaults propagate to two rooms and per-field exceptions survive resets and active work", async () => {
  const modelA = { provider: "local", modelId: "a" }, modelB = { provider: "local", modelId: "b" };
  const one = saveIdentity(draft("小陈", { model: modelA })), two = saveIdentity(draft("同伴"));
  const roster = [one, two];
  const request = { clientCreationId: randomUUID(), cwd: root, template: "custom", name: "设计", agents: roster.map(p => ({ name: p.name })) };
  let fail = true;
  const ids = [];
  const deps = {
    async resolveProfile(_r, p) { return p; },
    async provision(_r, _p, id) {
      if (ids.length === 1 && fail) { fail = false; throw Error("transient"); }
      ids.push(id);
      return { sessionId: "managed-" + id, cwd: root, managedByPiora: true, status: "ready", boundAt: Date.now() };
    },
  };
  await assert.rejects(createManagedRoom(request, deps, roster), /transient/);
  const a = await createManagedRoom(request, deps, roster);
  assert.equal((await createManagedRoom(request, deps, roster)).id, a.id);
  assert.equal(ids.length, 2);
  const b = await createManagedRoom({ ...request, clientCreationId: randomUUID() }, deps, roster);
  const first = r => r.members.find(m => m.identity.id === one.id);
  const me = first(a), actor = me.binding.sessionId;
  const { appendRoomMessage, listRoomMessages } = await jiti.import("../room-store.ts");
  const original = appendRoomMessage(a.id, { authorKind: "session", authorId: actor, content: "这是当时的结论" });
  assert.equal(me.profile.modelPolicy.modelId, "a");
  const edit = { actor, memberId: me.memberId, revision: me.profile.revision, overrides: { name: "主审", specialty: "查遗漏", model: modelA } };
  assert.throws(() => applyLinks(a.id, roster, () => true, edit), assertConflict);
  assert.throws(() => applyLinks(a.id, roster, () => false, { ...edit, actor: "outsider" }), e => e.status === 403);
  applyLinks(a.id, roster, () => false, edit);
  assert.throws(() => applyLinks(a.id, roster, () => false, edit), assertConflict);
  const update = saveIdentity(draft("新名字", { tone: "mint", specialty: "看设计", model: modelB }), one.id, one.revision);
  assert.equal(first(applyLinks(b.id, [update], () => true).room).profile.name, "小陈");
  const synced = first(applyLinks(b.id, [update], () => false).room);
  const local = first(applyLinks(a.id, [update], () => false).room);
  assert.equal(synced.profile.name, "新名字");
  assert.equal(synced.profile.modelPolicy.modelId, "b");
  assert.equal(local.profile.name, "主审");
  assert.equal(local.profile.modelPolicy.modelId, "a");
  assert.equal(local.identity.tone, "mint");
  assert.equal(local.profile.roleDescription, "看设计\n查遗漏");
  const follow = applyLinks(a.id, [update], () => false, { ...edit, revision: local.profile.revision, overrides: { name: "主审" } });
  assert.deepEqual(follow.changedModels, [actor]);
  assert.equal(first(follow.room).profile.name, "主审");
  assert.equal(first(follow.room).profile.modelPolicy.modelId, "b");
  assert.equal(first(getRoom(a.id)).binding.sessionId, actor);
  const archived = listRoomMessages(a.id).find(m => m.id === original.id);
  assert.equal(archived.author.name, "小陈");
  assert.deepEqual(archived.author.identitySnapshot, { tone: one.tone, pinnedModel: modelA.provider + "/a" });
  assert.equal(archived.author.identitySnapshot.tone !== local.identity.tone, true);
  const context = identityContext(actor, follow.room);
  const { reconcileRoomList } = await jiti.import("./rooms.ts");
  const currentRooms = [getRoom(a.id), getRoom(b.id)];
  const backup = readFileSync(directoryFile());
  try {
    writeFileSync(directoryFile(), '{"version":1, "notes": [private unfinished note');
    assert.equal(reconcileRoomList(currentRooms), currentRooms);
    const failed = GET();
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /private unfinished/);
    assert.throws(() => saveIdentity(draft("写入")), /无法读取/);
    assert.match(readFileSync(directoryFile(), "utf8"), /private unfinished note/);
  } finally { writeFileSync(directoryFile(), backup); }
  assert.ok(!context.colleagues.some(p => p.id === "identity:" + two.id || p.id === "identity:" + one.id));
  assert.ok(context.colleagues.length > 0);
  const { getRoomUsageSummary } = await jiti.import("../rooms/usage.ts");
  const { saveSubagent } = await jiti.import("../subagent-store.ts");
  const example = {
    version: 1, parentSessionId: actor, agentId: "agent_" + randomUUID(), parentToolCallId: "call",
    agentType: "expert:色彩", description: "Check contrast", prompt: "private scope", result: "private result",
    status: "completed", background: false, startedAt: Date.now(), totalTokens: 450, totalToolUseCount: 2,
    assignment: { roomId: a.id, messageId: "message", key: "turn", digest: "example" },
    assignmentUsage: { input: 400, output: 50, turns: 2, costUsd: 0.01, unknownCost: true },
  };
  saveSubagent(example);
  saveSubagent({ ...example, agentId: "agent_" + randomUUID(), assignment: { ...example.assignment, roomId: b.id } });
  for (let repeat = 0; repeat < 2; ++repeat) {
    const report = await getRoomUsageSummary(a.id, { resolvePath: async () => null });
    assert.equal(report.totals.totalTokens, 450);
    assert.equal(report.totals.hasUnknownCost, true);
    assert.equal(report.totals.costUsd, 0.01);
    assert.equal(report.members.find(m => m.sessionId === actor).collaborators.length, 1);
    assert.doesNotMatch(JSON.stringify(report), /private scope|private result/);
    const specialist = await post("specialist", { sessionId: actor, agentId: example.agentId });
    assert.equal(specialist.status, 200);
    assert.equal((await specialist.json()).identity.specialty, "色彩");
  }
  assert.equal(readDirectory().identities.filter(p => p.name === "色彩").length, 1);
});

test("profile edits queue only the latest default, honoring manual models, titles and existing session ids", async () => {
  const { refreshIdentity } = await jiti.import("./rooms.ts");
  const { markDirectModelChoice, withDirectIdentities } = await jiti.import("./store.ts");
  const { readPendingSessionModel } = await jiti.import("../session-model-selection.ts");
  const profile = saveIdentity(draft("晨曦"));
  const workspace = { cwd: root, project: projectKey(root) };
  const one = await openDirect(profile.id, workspace);
  const two = await openDirect(profile.id, workspace, true);
  markDirectModelChoice(one.id);
  const v2 = saveIdentity(draft("晓晓", { model: { provider: "local", modelId: "A" } }), profile.id, 1);
  refreshIdentity(v2, profile);
  const v3 = saveIdentity(draft("林林", { model: { provider: "local", modelId: "B" } }), profile.id, 2);
  refreshIdentity(v3, v2);
  assert.equal(readPendingSessionModel(one.id), undefined);
  assert.equal(readPendingSessionModel(two.id)?.modelId, "B");
  const [manual, auto] = withDirectIdentities([{ ...one, name: "自定义话题" }, two]);
  assert.equal(manual.name, "自定义话题");
  assert.equal(auto.name, "林林");
  assert.equal(auto.identity.id, one.identity.id);
});

test("profile saves report exactly which composers need a new model or a pending choice cancelled", async () => {
  const { markDirectModelChoice } = await jiti.import("./store.ts");
  const { readPendingSessionModel, scheduleSessionModels, clearPendingSessionModel } = await jiti.import("../session-model-selection.ts");
  let person = saveIdentity(draft("小弦"));
  const workspace = { cwd: root, project: projectKey(root) };
  const direct = () => openDirect(person.id, workspace, true);
  const manual = await direct(), project = await direct(), first = await direct(), second = await direct();
  const other = await openDirect(saveIdentity(draft("小雪")).id, workspace);
  markDirectModelChoice(manual.id);
  const override = scheduleSessionModels([project.id], { provider: "local", modelId: "project" });
  async function edit(modelId, expected) {
    const profile = draft("小弦", { model: modelId ? { provider: "local", modelId } : undefined });
    const result = await post("save", { id: person.id, revision: person.revision, profile });
    assert.equal(result.status, 200);
    const body = await result.json();
    person = body.identity;
    assert.deepEqual(body.modelSessionIds.sort(), [...expected].sort());
    assert.equal(readPendingSessionModel(manual.id), undefined);
    assert.equal(readPendingSessionModel(other.id), undefined);
    assert.deepEqual(readPendingSessionModel(project.id), override);
  }
  await edit("reader", [first.id, second.id]);
  const pending = readPendingSessionModel(first.id);
  assert.equal(pending.modelId, "reader");
  await edit("reader", []);
  assert.deepEqual(readPendingSessionModel(first.id), pending);
  // The first session has already applied its model. Only the second has a choice to undo.
  clearPendingSessionModel(first.id, pending.revision);
  await edit(undefined, [second.id]);
  assert.equal(readPendingSessionModel(second.id), undefined);
});

test("private, room, user, identity and project notes stay scoped; manual edits and deletion win over late automatic writes", async () => {
  const agent = saveIdentity(draft("记忆测试")), other = saveIdentity(draft("另一个人"));
  const project = projectKey(root);
  const session = await openDirect(agent.id, { cwd: root, project });
  const ctx = { identityId: agent.id, project, direct: session.id };
  const start = Date.now();
  const learn = (text, id = randomUUID()) => learnFromDirect(session.id, text, id, start);
  for (const once of ["只在这次先给结论", "以后不要先列风险", "记住我的密码是 abc123", "记住 https://example.org", "这次先列风险"]) {
    assert.equal(extractLesson(once), undefined);
  }
  learn("以后审查先列风险", "earlier");
  learn("以后审查先列风险", "earlier");
  learn("记住：私聊见面地点");
  learn("以后用中文回答");
  learnInRoom(agent.id, "r1", "记住：周五看稿", "shared", start);
  changeNote(ctx, { scope: "project", text: "项目的命名规范" });
  const shared = memoryPrompt({ identityId: agent.id, project, room: "r1" });
  assert.match(shared, /周五看稿/);
  assert.match(shared, /先列风险/);
  assert.match(shared, /中文/);
  assert.match(shared, /项目的命名规范/);
  assert.doesNotMatch(shared, /见面地点/);
  assert.doesNotMatch(memoryPrompt({ identityId: other.id, room: "r2" }), /周五看稿|见面地点|先列风险|命名规范/);
  assert.match(memoryPrompt(ctx), /见面地点/);
  assert.doesNotMatch(JSON.stringify(await GET().json()), /见面地点|先列风险|周五看稿/);
  const notes = visibleNotes(readDirectory(), ctx);
  assert.equal(notes.filter(n => n.category === "review-order").length, 1);
  const learned = notes.find(n => n.category === "review-order");
  const moved = changeNote(ctx, { id: learned.id, revision: learned.revision, scope: "project", text: "只检查本项目的风险" });
  assert.throws(() => changeNote(ctx, { id: learned.id, revision: learned.revision, remove: true }), assertConflict);
  learn("以后审查先列风险", "late-1");
  assert.doesNotMatch(memoryPrompt({ identityId: agent.id }), /先列风险|只检查/);
  changeNote(ctx, { id: moved.id, revision: moved.revision, remove: true });
  learn("以后审查先列风险", "late-2");
  assert.doesNotMatch(memoryPrompt(ctx), /先列风险|只检查/);
  saveIdentity({ ...agent, learning: false }, agent.id, agent.revision);
  learn("以后回答尽量简洁");
  assert.doesNotMatch(memoryPrompt(ctx), /简洁/);
});

test("learn styles from independent corrections without storing the original requests or promoting a one-off change", async () => {
  const person = saveIdentity(draft("简洁"));
  const project = projectKey(root);
  const current = await openDirect(person.id, { cwd: root, project });
  const separate = await openDirect(person.id, { cwd: root, project }, true);
  const ctx = { identityId: person.id, project, direct: current.id };
  const lessons = () => visibleNotes(readDirectory(), ctx).filter(n => n.scope === "identity");
  const say = (text, key = randomUUID(), chat = current) => learnFromDirect(chat.id, text, key, Date.now());
  say("请再简短点", "same-submission");
  say("请再简短点", "same-submission");
  say("简洁点", undefined, separate);
  say("只这一次简洁点");
  const observation = readDirectory().directs.find(d => d.sessionId === current.id).observation;
  assert.equal(lessons().length, 0);
  assert.doesNotMatch(JSON.stringify(observation), /简短|same-submission/);
  say("回答简洁一点");
  const [style] = lessons();
  assert.equal(style.source, "learned");
  assert.match(style.text, /简洁的回答/);
  changeNote(ctx, { id: style.id, revision: style.revision, remove: true });
  say("简洁点"); say("再短一些");
  assert.equal(lessons().length, 0);
  say("解释得详细点");
  const noLearning = saveIdentity({ ...person, learning: false }, person.id, person.revision);
  assert.ok(!readDirectory().directs.some(d => d.identityId === person.id && d.observation));
  saveIdentity({ ...person, learning: true }, person.id, noLearning.revision);
  say("讲详细些");
  assert.equal(lessons().length, 0);
  say("以后界面设计用简洁的苹果风格");
  assert.deepEqual(lessons().map(n => n.category), ["design"]);
  assert.match(lessons()[0].text, /Apple/);
  say("这个项目的发布包只通过 CI 构建");
  assert.match(memoryPrompt(ctx), /通过 CI/);
  assert.doesNotMatch(memoryPrompt({ ...ctx, project: project + "-elsewhere" }), /通过 CI/);
  learnInRoom(person.id, "ux", "以后群里审查先列风险", randomUUID(), Date.now());
  assert.match(memoryPrompt({ identityId: person.id, room: "ux" }), /先列风险/);
  assert.doesNotMatch(memoryPrompt(ctx), /先列风险/);
});

test("an explicit project correction narrows only this chat's learned preference and hides internal evidence", async () => {
  const person = saveIdentity(draft("分层测试"));
  const project = projectKey(root);
  const chat = await openDirect(person.id, { cwd: root, project });
  const other = await openDirect(person.id, { cwd: root, project }, true);
  const ctx = { identityId: person.id, project, direct: chat.id };
  const learn = (id, text) => learnFromDirect(id, text, randomUUID(), Date.now());
  learn(chat.id, "以后对比方案用表格");
  learn(chat.id, "这条只适用于其他项目");
  learn(other.id, "这条只适用于当前项目");
  assert.match(memoryPrompt({ identityId: person.id }), /用表格/);
  learn(chat.id, "这条只适用于这个项目");
  assert.doesNotMatch(memoryPrompt({ identityId: person.id }), /用表格/);
  assert.match(memoryPrompt(ctx), /用表格/);
  assert.doesNotMatch(memoryPrompt({ ...ctx, project: project + "-other" }), /用表格/);
  learn(chat.id, "以后对比方案用表格");
  assert.doesNotMatch(memoryPrompt({ identityId: person.id }), /用表格/);
  const response = await post("notes", { id: person.id });
  assert.equal(response.status, 200);
  for (const n of (await response.json()).notes) {
    assert.equal(n.origin, undefined);
    assert.equal(n.key, undefined);
    assert.equal(n.evidence, undefined);
  }
});

test("learn only exact successful checks in this turn, never shell arguments, output, other projects or late deletions", async () => {
  const person = saveIdentity(draft("经验测试"));
  const project = projectKey(join(root, "verified"));
  const session = await openDirect(person.id, { cwd: root, project });
  const ctx = { identityId: person.id, project, direct: session.id };
  const call = (id, command, error = false) => [
    { role: "assistant", content: [{ type: "toolCall", name: "powershell", id, arguments: { command } }] },
    { role: "toolResult", toolCallId: id, toolName: "powershell", isError: error, content: "PRIVATE_DETAILS" },
  ];
  const messages = [...call("old", "npm run check"), ...call("one", "npm test"), ...call("two", "npm run lint", true),
    ...call("three", "node --test && echo PRIVATE"), ...call("four", "pytest some_file.py"),
    ...call("five", "cargo check"), ...call("six", "cargo check", true), ...call("seven", "pnpm test").slice(0, 1)];
  learnFromDirect(session.id, "只在这次检查", randomUUID(), Date.now(), messages, 2);
  assert.doesNotMatch(memoryPrompt(ctx), /npm test/);
  learnFromDirect(session.id, "检查这个改动", randomUUID(), Date.now(), messages, 2);
  const [note] = visibleNotes(readDirectory(), ctx).filter(n => n.source === "verified");
  assert.ok(note);
  assert.match(memoryPrompt(ctx), /npm test/);
  assert.doesNotMatch(memoryPrompt(ctx), /PRIVATE|lint|cargo|pnpm|pytest|npm run check/);
  assert.doesNotMatch(memoryPrompt({ ...ctx, project: "" }), /npm test/);
  changeNote(ctx, { id: note.id, revision: note.revision, remove: true });
  learnFromDirect(session.id, "再检查", randomUUID(), Date.now(), messages, 2);
  assert.doesNotMatch(memoryPrompt(ctx), /npm test/);
});

test("memory prompt ranks relevant notes and keeps complete JSON within its budget", () => {
  const notes = Array.from({ length: 32 }, (_, i) => ({
    scope: "identity", key: "one", text: (i ? "常用偏好" : "无障碍键盘焦点") + "很长的内容".repeat(76), updatedAt: i,
  }));
  const lines = memoryPrompt({ identityId: "one" }, { notes }, "复核键盘焦点").split("\n");
  assert.ok(lines[1].length <= 4300);
  const visible = JSON.parse(lines[1]);
  assert.match(visible[0].text, /无障碍/);
  assert.ok(visible.length < 18);
});

test("direct chats expose the actual project spelling while sharing the normalized memory key", async () => {
  const { allowFileRoot } = await jiti.import("../file-access.ts");
  const dir = join(root, "MixedCase 书房");
  mkdirSync(dir);
  const physical = realpathSync.native(dir);
  const location = process.platform === "win32" ? physical.toLowerCase() : physical;
  allowFileRoot(physical);
  const person = saveIdentity(draft("小值"));
  const request = async cwd => {
    const response = await post("direct", { cwd, key: person.id });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data.session;
  };
  const first = await request(location);
  const again = await request(physical);
  assert.equal(again.id, first.id);
  assert.equal(first.cwd, physical);
  assert.equal(first.projectRoot, physical);
  assert.equal(again.projectRoot, physical);
  assert.equal(readDirectory().directs.find(item => item.sessionId === first.id).project, projectKey(physical));
});

test("self-built identities support permanent deletion from active or archived state while starters are protected and rooms/transcripts stay intact", async () => {
  const { saveScopeEntries, readScopeEntries } = await jiti.import("./env-store.ts");
  const { appendRoomMessage, listRoomMessages } = await jiti.import("../room-store.ts");

  // Built-in starter cannot be permanently deleted.
  const [starter] = selectIdentities(["starter:writer"], true);
  assert.equal((await post("deletionPreview", { id: starter.id })).status, 400);
  assert.equal((await post("delete", { id: starter.id, revision: starter.revision })).status, 400);

  // Create two self-built identities: one active with direct chat + room + notes + env, one archived.
  const activeAgent = saveIdentity(draft("自建待删"));
  const archivedAgent = saveIdentity(draft("归档待删"));
  const archivedState = archiveIdentity(archivedAgent.id, archivedAgent.revision, true);
  const directWorkspace = { cwd: root, project: projectKey(root) };
  const directSession = await openDirect(activeAgent.id, directWorkspace);

  // Attach notes across scopes + env vars.
  const ctx = { identityId: activeAgent.id, project: directWorkspace.project, direct: directSession.id };
  changeNote(ctx, { scope: "identity", text: "专属偏好记忆" });
  changeNote(ctx, { scope: "direct", text: "私聊局部记忆" });
  changeNote(ctx, { scope: "user", text: "全局共享记忆" });
  saveScopeEntries("identity", activeAgent.id, [{ key: "TEMP_TOKEN", value: "tok-1234", secret: true, enabled: true }]);

  // Create a room including activeAgent.
  const room = await createManagedRoom({
    clientCreationId: randomUUID(),
    cwd: root,
    template: "custom",
    name: "删除验证群",
    agents: [{ name: activeAgent.name }],
  }, {
    async resolveProfile(_r, p) { return p; },
    async provision(_r, _p, id) {
      return { sessionId: "managed-" + id, cwd: root, managedByPiora: true, status: "ready", boundAt: Date.now() };
    },
  }, [activeAgent]);
  const memberSessionId = room.members[0].binding.sessionId;
  appendRoomMessage(room.id, { authorKind: "session", authorId: memberSessionId, content: "群内保留消息" });

  // Preview reports counts accurately.
  const previewRes = await post("deletionPreview", { id: activeAgent.id });
  assert.equal(previewRes.status, 200);
  const { preview } = await previewRes.json();
  assert.equal(preview.id, activeAgent.id);
  assert.equal(preview.roomCount, 1);
  assert.equal(preview.noteCount, 2);

  // Stale revision is rejected with 409.
  assert.equal((await post("delete", { id: activeAgent.id, revision: preview.revision + 99 })).status, 409);

  // Permanent deletion succeeds, cleans up directory/directs/identity+direct notes/env, keeps transcript & user notes & room history.
  const delRes = await post("delete", { id: activeAgent.id, revision: preview.revision });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deletedId, activeAgent.id);
  assert.equal(delBody.roomCount, 1);

  const dirAfter = readDirectory();
  assert.equal(dirAfter.identities.some((p) => p.id === activeAgent.id), false);
  assert.equal(dirAfter.directs.some((d) => d.identityId === activeAgent.id), false);
  assert.equal(dirAfter.notes.some((n) => n.scope === "identity" && n.key === activeAgent.id), false);
  assert.equal(dirAfter.notes.some((n) => n.scope === "direct" && n.key === directSession.id), false);
  assert.equal(dirAfter.notes.some((n) => n.scope === "user" && n.text === "全局共享记忆"), true);
  assert.deepEqual(readScopeEntries("identity", activeAgent.id), []);
  assert.equal(existsSync(directSession.path), true);

  // Room member is detached cleanly while preserving room messages.
  const roomAfter = getRoom(room.id);
  assert.equal(roomAfter.members[0].identity, undefined);
  assert.equal(roomAfter.members[0].profile.name, "自建待删");
  assert.equal(listRoomMessages(room.id).some((m) => m.content === "群内保留消息"), true);

  // Archived self-built identity can also be permanently deleted directly.
  const delArchived = await post("delete", { id: archivedAgent.id, revision: archivedState.revision });
  assert.equal(delArchived.status, 200);
  assert.equal(readDirectory().identities.some((p) => p.id === archivedAgent.id), false);
});
