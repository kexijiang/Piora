import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-ux-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "..") } });
const rooms = await jiti.import("./room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("./room-session-isolation.ts");
const { getTeamRunStore, resetTeamRunStoreForTests } = await jiti.import("./team-run-store.ts");
const { TeamCoordinatorService, resetTeamCoordinatorForTests } = await jiti.import("./team-coordinator-service.ts");
const { submitRoomMessage: submit, drainRoomSubmissions, listRoomSubmissions, startRoomIntakeTask } = await jiti.import("./room-submissions.ts");
const roomSelectionServices = {
  assess: async () => ({ suitable: true, confidence: 50, reason: "可接待这条消息" }),
  classifyTeamTask: async () => false,
};
const submitRoomMessage = (roomId, input) => submit(roomId, input, roomSelectionServices);
const { isRoomBroadcast, resolveRoomMentions } = await jiti.import("./room-chat-routing.ts");
const { adjustRoomMentions } = await jiti.import("./room-composer.ts");
const { createManagedRoom } = await jiti.import("./room-creation.ts");
const { roomArtifactDownload } = await jiti.import("./room-downloads.ts");
const { GET: downloadArtifact } = await jiti.import("../app/api/rooms/[id]/artifacts/[artifactId]/route.ts");
const { POST: postMessage } = await jiti.import("../app/api/rooms/[id]/messages/route.ts");
const { GET: downloadAttachment } = await jiti.import("../app/api/rooms/[id]/messages/[messageId]/attachments/[index]/route.ts");
const { allowFileRoot } = await jiti.import("./allowed-roots.ts");
const { closeReadWorkers } = await jiti.import("./read-worker.ts");
const { roomUxEn, roomUxZh } = await jiti.import("./i18n/messages/room-ux.ts");
const commands = new Map();
let failNext = false;
let failCancellation = false;
const cancellationCalls = [];
const router = {
  async dispatchSessionMessage(input) {
    const existing = [...commands.values()].find((command) => command.idempotencyKey === input.idempotencyKey);
    if (existing) return { accepted: true, commandId: existing.commandId, sessionId: existing.targetSessionId, status: existing.status };
    const command = { ...input, commandId: randomUUID(), status: failNext ? "failed" : "queued" };
    failNext = false; commands.set(command.commandId, command);
    return { accepted: true, commandId: command.commandId, sessionId: input.targetSessionId, status: command.status };
  },
  async getCommand(id) { return commands.get(id); },
  subscribeEvents() { return () => {}; },
  async cancelCommand(id) { cancellationCalls.push(id); if (failCancellation) throw new Error("cancel transport unavailable"); commands.get(id).status = "cancelled"; },
};

test("U-5: Team decision cards, budget controls, progress, board and task details have complete bilingual copy", () => {
  const keys = [
    "planApprovalTitle", "planApprovalApprove", "planApprovalRevise", "planApprovalRevisePlaceholder", "planApprovalFeedback",
    "planApprovalSubmitRevision", "planApprovalApproved", "planApprovalRevised", "planApprovalReview",
    "planApprovalPolicy", "planApprovalNever", "planApprovalAuto", "planApprovalAlways", "adaptiveReplan",
    "waitingPlanApproval", "waitingBudget", "budgetTitle", "budgetExtend", "budgetStop", "budgetResolved", "budgetReview",
    "budgetTimeMinutes", "budgetDispatches", "budgetUnlimited",
    "runProgress", "viewTaskBoard", "runProgressActive", "runProgressReview", "replanInProgress",
    "taskGroupPending", "taskGroupActive", "taskGroupReview", "taskGroupDone", "taskGroupAttention",
    "taskUnassigned", "taskAttempt", "taskAttemptNumber", "taskDependencyCount", "taskIntegration", "taskHighRisk",
    "taskAcceptanceCriteria", "taskDependencies", "handoffDeliverables", "handoffDecisions", "handoffOpenIssues",
    "handoffChangedPaths", "handoffNotes", "taskHistory", "taskLastProgress",
    "attemptSubmitted", "attemptChangesRequested", "attemptFailed", "attemptBlocked", "attemptInterrupted", "attemptDispatchFailed",
    "taskCoordinatorNotes", "taskReviews", "taskReviewRound", "reviewApproved", "findingCritical", "findingHigh", "findingMedium", "findingLow",
    "runtimeEvidence", "modelEvidence", "taskRelatedMessages", "replanLog", "planRevision",
    "replanDecisionRevise", "replanDecisionContinue", "replanDecisionQuestion", "replanDecisionFail",
    "replanTriggerBlocked", "replanTriggerFailed", "replanTriggerReview", "replanTriggerGuidance", "replanTriggerIntegration",
  ];
  for (const key of keys.map((item) => `roomUx.${item}`)) {
    const zh = roomUxZh[key];
    const en = roomUxEn[key];
    assert.ok(zh?.trim(), `Missing zh-CN: ${key}`);
    assert.ok(en?.trim(), `Missing en-US: ${key}`);
    assert.notEqual(zh, en, `Expected localized copy: ${key}`);
    assert.deepEqual(zh.match(/\{\w+\}/g)?.sort(), en.match(/\{\w+\}/g)?.sort(), `Placeholder mismatch: ${key}`);
  }
});
globalThis.__pioraSessionMessageRouter = router;
const store = getTeamRunStore();
globalThis.__pioraTeamCoordinator = new TeamCoordinatorService({ store, router });
test.after(async () => {
  resetTeamCoordinatorForTests(); resetTeamRunStoreForTests(); delete globalThis.__pioraSessionMessageRouter;
  await closeReadWorkers();
  delete process.env.PIORA_ROOMS_ROOT; delete process.env.PI_CODING_AGENT_DIR; rmSync(root, { recursive: true, force: true });
});

function room() {
  const result = rooms.createRoom({ name: "验收", creator: { sessionId: randomUUID(), name: "阿策", role: "coordinator", cwd: root } });
  rooms.addRoomMember(result.id, { sessionId: randomUUID(), name: "小研", role: "worker", cwd: root });
  rooms.configureRoomCoordination(result.id, { mode: "team", coordinatorSessionId: result.members[0].binding.sessionId });
  return ensureRoomSessionIsolation(result.id);
}
const input = (r, content, extra = {}) => ({ sessionId: r.members[0].binding.sessionId, clientPromptId: randomUUID(), content, ...extra });

test("legacy migration preserves exact retries from old and current actor ids but rejects new sends from retired ids", async () => {
  const legacy = rooms.createRoom({ name: "Legacy retry", creator: { sessionId: randomUUID(), cwd: root } });
  const value = input(legacy, "Retain this exact send");
  const first = await submitRoomMessage(legacy.id, value);
  assert.equal(first.submission.status, "delivered");
  const current = rooms.getRoom(legacy.id);
  assert.notEqual(current.members[0].sessionId, value.sessionId);
  const oldRetry = await submitRoomMessage(legacy.id, value);
  const newRetry = await submitRoomMessage(legacy.id, { ...value, sessionId: current.members[0].sessionId });
  assert.equal(oldRetry.message.id, first.message.id);
  assert.equal(newRetry.message.id, first.message.id);
  assert.deepEqual(newRetry.submission.commandIds, first.submission.commandIds);
  const httpRetry = await postMessage(
    new Request(`http://localhost/api/rooms/${legacy.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    }),
    { params: Promise.resolve({ id: legacy.id }) },
  );
  assert.equal(httpRetry.status, 201, "HTTP retry with migrated receipt sessionId must succeed");
  const httpRetiredNew = await postMessage(
    new Request(`http://localhost/api/rooms/${legacy.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...value, clientPromptId: randomUUID() }),
    }),
    { params: Promise.resolve({ id: legacy.id }) },
  );
  assert.equal(httpRetiredNew.status, 403, "HTTP new send with retired sessionId must still be rejected");
  await assert.rejects(submitRoomMessage(legacy.id, { ...value, content: "changed" }), { code: "TEAM_REVISION_CONFLICT" });
  await assert.rejects(submitRoomMessage(legacy.id, { ...value, clientPromptId: randomUUID() }), { code: "TEAM_INVALID_CONTEXT" });
});

test("concurrent retries create one durable message and one command; semantic defaults preserve the receipt", async () => {
  const r = room(); const value = input(r, "你好");
  const before = commands.size;
  const values = await Promise.all(Array.from({ length: 8 }, () => submitRoomMessage(r.id, value)));
  assert.equal(new Set(values.map((result) => result.message.id)).size, 1);
  assert.equal(commands.size - before, 1);
  assert.equal((await submitRoomMessage(r.id, { ...value, mentions: [], attachments: [], intent: "auto" })).submission.status, "delivered");
  await assert.rejects(submitRoomMessage(r.id, { ...value, content: "另一条" }), { code: "TEAM_REVISION_CONFLICT" });
});

test("known failed deliveries can retry without duplicating the user message", async () => {
  const r = room(); const value = input(r, "失败后重试"); failNext = true;
  const failed = await submitRoomMessage(r.id, value);
  assert.equal(failed.submission.status, "error");
  const retried = await submitRoomMessage(r.id, value);
  assert.equal(retried.submission.status, "delivered"); assert.equal(retried.message.id, failed.message.id);
  assert.equal(retried.submission.commandIds.length, 2);
});

test("a slow member dispatch does not delay the durable HTTP receipt for the next group message", { timeout: 15000 }, async () => {
  const r = room();
  const first = input(r, "先讨论这个问题");
  const second = input(r, "再同步一条群消息", { intent: "share" });
  const dispatchEntered = Promise.withResolvers();
  const allowDispatch = Promise.withResolvers();
  const dispatch = router.dispatchSessionMessage;
  router.dispatchSessionMessage = async function (value) {
    if (value.content.includes(first.content)) {
      dispatchEntered.resolve();
      await allowDispatch.promise;
    }
    return dispatch.call(this, value);
  };
  let next;
  let timer;
  try {
    const initial = await submit(r.id, first, roomSelectionServices, true);
    await dispatchEntered.promise;
    next = postMessage(
      new Request(`http://localhost/api/rooms/${r.id}/messages`, { method: "POST", body: JSON.stringify(second) }),
      { params: Promise.resolve({ id: r.id }) },
    );
    const response = await Promise.race([next, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("POST waited for an unrelated member dispatch")), 2000);
    })]);
    assert.equal(response.status, 201);
    const { message, submission } = await response.json();
    assert.equal(submission.status, "accepted");
    assert.equal(message.clientPromptId, second.clientPromptId);
    assert.equal(rooms.findRoomMessage(r.id, message.id).content, second.content);
    assert.equal(listRoomSubmissions(r.id).find((item) => item.clientPromptId === first.clientPromptId)?.status, "accepted");
    const retry = await submit(r.id, first, roomSelectionServices, true);
    assert.equal(retry.message.id, initial.message.id);
    assert.equal(rooms.listRoomMessages(r.id).filter((item) => item.clientPromptId === first.clientPromptId).length, 1);
  } finally {
    clearTimeout(timer);
    allowDispatch.resolve();
    try { await next; await drainRoomSubmissions(r.id); }
    finally { router.dispatchSessionMessage = dispatch; }
  }
});

test("a provider failure during intake remains in durable group history exactly once", async () => {
  const r = room(); const message = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: r.members[0].sessionId, content: "开始验收" });
  let listener;
  const failingRouter = {
    async dispatchSessionMessage() { return { accepted: true, commandId: "failed-intake", status: "running" }; },
    subscribeEvents(_id, callback) { listener = callback; return () => {}; },
    async getCommand() { return { status: "running" }; },
  };
  const { dispatchRoomChat } = await jiti.import("./room-chat.ts");
  await dispatchRoomChat(r.id, { messageId: message.id, content: message.content, router: failingRouter, intake: true });
  const event = { type: "command_failed", commandId: "failed-intake", errorMessage: "403: AccessDenied.Unpurchased" };
  listener(event); listener(event);
  const failures = rooms.listRoomMessages(r.id).filter((entry) => entry.correlationId === "room-command:failed-intake:error");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].replyTo, message.id);
  assert.match(failures[0].content, /403.*AccessDenied.Unpurchased/);
});

test("explicit queued tasks advance after termination without an open UI", async () => {
  const r = room(); const actor = r.members[0];
  const first = await store.createTeamRun({ roomId: r.id, objective: "first", coordinatorMemberId: actor.memberId, createdBy: { kind: "user", id: actor.binding.sessionId } });
  const queued = await submitRoomMessage(r.id, input(r, "second", { intent: "new_task" }));
  assert.equal(queued.submission.status, "queued");
  await globalThis.__pioraTeamCoordinator.cancelRun(r.id, first.id, "停止");
  const deadline = Date.now() + 5000;
  while (listRoomSubmissions(r.id)[0].status === "queued" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  const receipt = listRoomSubmissions(r.id)[0];
  assert.equal(receipt.status, "delivered"); assert.notEqual(receipt.teamRunId, first.id);
  assert.equal(rooms.findRoomMessageByCorrelationId(r.id, `team:${receipt.teamRunId}:accepted`)?.replyTo, queued.message.id);
  await assert.rejects(globalThis.__pioraTeamCoordinator.resumeRun(r.id, first.id), { code: "TEAM_REVISION_CONFLICT" });
});

test("intake creates a run whose acknowledgment replies to the original room message", async () => {
  const r = room();
  const { message, submission } = await submitRoomMessage(r.id, input(r, "准备发布说明"));
  assert.equal(submission.status, "delivered");
  const command = commands.get(submission.commandIds[0]);
  assert.ok(command);
  const run = await startRoomIntakeTask(r.id, command.targetSessionId, message.id, message.content);
  assert.equal(run.sourceMessageId, message.id);
  assert.equal(rooms.findRoomMessageByCorrelationId(r.id, `team:${run.id}:accepted`)?.replyTo, message.id);
});

test("clear work in a normal team message creates one acknowledged run without an intake turn", async () => {
  const r = room();
  const objective = "修复路径显示。\n先核对布局，然后修改并验证。";
  const value = input(r, objective);
  let classifications = 0;
  let assessments = 0;
  const services = {
    async classifyTeamTask(member, content) {
      classifications++;
      assert.equal(member.memberId, r.coordination.coordinatorMemberId);
      assert.equal(content, objective);
      return true;
    },
    async assess() { assessments++; return roomSelectionServices.assess(); },
  };
  const results = await Promise.all(Array.from({ length: 4 }, () => submit(r.id, value, services)));
  const { message, submission } = results[0];
  assert.equal(classifications, 1);
  assert.equal(assessments, 0);
  assert.equal(submission.intent, "auto");
  assert.equal(submission.status, "delivered");
  assert.equal(submission.memberSelection, undefined);
  assert.deepEqual(submission.commandIds, []);
  assert.deepEqual(new Set(results.map(({ submission }) => submission.teamRunId)), new Set([submission.teamRunId]));
  const run = store.getTeamRun(r.id, submission.teamRunId);
  assert.equal(run.objective, objective);
  assert.equal(run.sourceMessageId, message.id);
  assert.equal(store.listTeamRuns(r.id).length, 1);
  assert.equal(rooms.findRoomMessageByCorrelationId(r.id, `team:${run.id}:accepted`)?.replyTo, message.id);

  const receiptPath = join(r.paths.shared, "submissions", createHash("sha256").update(value.clientPromptId).digest("hex") + ".json");
  const saved = JSON.parse(readFileSync(receiptPath, "utf8"));
  delete saved.teamRunId;
  saved.status = "accepted";
  writeFileSync(receiptPath, JSON.stringify(saved));
  const retry = await submit(r.id, value, services);
  assert.equal(retry.submission.status, "delivered");
  assert.equal(retry.submission.teamRunId, run.id);
  assert.equal(classifications, 1);
  assert.equal(assessments, 0);
  assert.deepEqual(store.getTeamRun(r.id, run.id).guidance ?? [], []);
  assert.equal(rooms.listRoomMessages(r.id).filter(({ correlationId }) => correlationId === `team:${run.id}:accepted`).length, 1);
});

test("ordinary conversation and a reply use existing intake instead of creating a run", async () => {
  const r = room();
  let classifications = 0;
  const services = { ...roomSelectionServices, async classifyTeamTask() { classifications++; return false; } };
  const conversation = await submit(r.id, input(r, "你好，怎么叫你？"), services);
  assert.equal(conversation.submission.status, "delivered");
  assert.ok(conversation.submission.memberSelection?.selectedMemberId);
  assert.equal(conversation.submission.commandIds.length, 1);
  const parent = rooms.appendRoomMessage(r.id, { authorKind: "session", authorId: r.members[1].binding.sessionId, content: "这是一个回复" });
  const reply = await submit(r.id, input(r, "请继续讨论", { replyTo: parent.id }), services);
  assert.equal(commands.get(reply.submission.commandIds[0]).targetSessionId, r.members[1].binding.sessionId);
  assert.equal(store.listTeamRuns(r.id).length, 0);
  assert.equal(classifications, 1);
});

test("a run started during classification receives the automatic message as guidance", { timeout: 10000 }, async () => {
  const r = room();
  let startClassification;
  const started = new Promise(resolve => { startClassification = resolve; });
  let finishClassification;
  const decision = new Promise(resolve => { finishClassification = resolve; });
  const pending = submit(r.id, input(r, "补充一项检查"), {
    ...roomSelectionServices,
    async classifyTeamTask() { startClassification(); return decision; },
  });
  await started;
  const explicit = await submitRoomMessage(r.id, input(r, "开始任务", { intent: "new_task" }));
  finishClassification(true);
  const automatic = await pending;
  assert.equal(automatic.submission.status, "delivered");
  assert.equal(automatic.submission.teamRunId, explicit.submission.teamRunId);
  assert.equal(automatic.submission.supplementedRun, true);
  const run = store.getTeamRun(r.id, explicit.submission.teamRunId);
  assert.equal(store.listTeamRuns(r.id).length, 1);
  assert.equal(run.guidance.at(-1)?.messageId, automatic.message.id);
  assert.equal(rooms.findRoomMessageByCorrelationId(r.id, `team:${run.id}:accepted`)?.replyTo, explicit.message.id);
});

test("unrelated guidance stays waiting; old question generations cannot resume the current question", async () => {
  const r = room(); const value = await submitRoomMessage(r.id, input(r, "开展任务", { intent: "new_task" }));
  let run = store.getTeamRun(r.id, value.submission.teamRunId);
  run = await store.appendTeamRunEvents(r.id, run.id, run.revision, [{ type: "run.waiting_user", reason: "选 A 吗？" }]);
  const question = rooms.appendRoomMessage(r.id, { authorKind: "system", authorId: "piora", content: "选 A 吗？", kind: "question", teamRunId: run.id, correlationId: `team:${run.id}:question:0` });
  const guidance = await submitRoomMessage(r.id, input(r, "顺便检查布局"));
  assert.equal(store.getTeamRun(r.id, run.id).phase, "waiting_user");
  assert.equal(store.getTeamRun(r.id, run.id).guidance[0].messageId, guidance.message.id);
  const answer = await submitRoomMessage(r.id, input(r, "选 A", { intent: "answer", replyTo: question.id }));
  assert.equal(answer.submission.status, "delivered");
  run = store.getTeamRun(r.id, run.id);
  run = await store.appendTeamRunEvents(r.id, run.id, run.revision, [{ type: "run.waiting_user", reason: "另一个问题" }]);
  const stale = await submitRoomMessage(r.id, input(r, "旧问题的迟到回答", { intent: "answer", replyTo: question.id }));
  assert.equal(stale.submission.status, "error"); assert.equal(store.getTeamRun(r.id, run.id).phase, "waiting_user");
});

test("syncing a thread result publishes a message without starting or steering work", async () => {
  const r = room(); const before = commands.size;
  assert.equal((await submitRoomMessage(r.id, input(r, "话题结论", { intent: "share" }))).submission.status, "delivered");
  assert.equal(commands.size, before); assert.equal(store.listTeamRuns(r.id).length, 0);
});

test("a fresh process recovers an applied answer after a lost receipt without resuming a later question", async () => {
  const r = room();
  const started = await submitRoomMessage(r.id, input(r, "开始任务", { intent: "new_task" }));
  let run = store.getTeamRun(r.id, started.submission.teamRunId);
  run = await store.appendTeamRunEvents(r.id, run.id, run.revision, [{ type: "run.waiting_user", reason: "第一个问题" }]);
  const question = rooms.appendRoomMessage(r.id, { authorKind: "system", authorId: "piora", content: "第一个问题", kind: "question", teamRunId: run.id, correlationId: `team:${run.id}:question:0` });
  const answer = await submitRoomMessage(r.id, input(r, "回答第一个问题", { intent: "answer", replyTo: question.id }));
  assert.equal(answer.submission.status, "delivered");
  run = store.getTeamRun(r.id, run.id);
  run = await store.appendTeamRunEvents(r.id, run.id, run.revision, [{ type: "run.waiting_user", reason: "另一个待回答问题" }]);
  const receiptPath = join(r.paths.shared, "submissions", `${createHash("sha256").update(answer.submission.clientPromptId).digest("hex")}.json`);
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  receipt.status = "accepted"; delete receipt.teamRunId;
  writeFileSync(receiptPath, JSON.stringify(receipt), { flush: true });
  const script = `import {createJiti} from 'jiti';
    const jiti=createJiti(process.cwd()+'/package.json');
    const {drainRoomSubmissions,listRoomSubmissions}=await jiti.import('./lib/room-submissions.ts');
    await drainRoomSubmissions(${JSON.stringify(r.id)});
    process.stdout.write(JSON.stringify(listRoomSubmissions(${JSON.stringify(r.id)})));`;
  const recovered = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: join(import.meta.dirname, ".."), encoding: "utf8", timeout: 20000,
    env: { ...process.env, PI_CODING_AGENT_DIR: join(root, "isolated-agent") },
  })).find((item) => item.clientPromptId === answer.submission.clientPromptId);
  assert.equal(recovered.status, "delivered"); assert.equal(recovered.teamRunId, run.id);
  assert.equal(store.getTeamRun(r.id, run.id).phase, "waiting_user");
  assert.equal(store.listTeamRunEvents(r.id, run.id).filter((entry) => entry.event.type === "run.resumed").length, 1);
});

test("stable mention IDs survive rename; duplicates, prefixes and code cannot select an arbitrary member", () => {
  const r = room(); const selected = r.members[1];
  selected.profile.name = "小研二";
  assert.deepEqual(resolveRoomMentions(r, "@小研 请检查", [{ memberId: selected.memberId, start: 0, end: 3 }]), [selected.memberId]);
  assert.deepEqual(resolveRoomMentions(r, "@小研，请检查"), []);
  assert.deepEqual(resolveRoomMentions(r, "`@小研二`\n```\n@阿策\n```"), []);
  assert.equal(isRoomBroadcast("`@all`\n> @所有人 请看引用"), false);
  assert.equal(isRoomBroadcast("@Everyone 请发表意见"), true);
  selected.profile.name = "阿策";
  assert.deepEqual(resolveRoomMentions(r, "@阿策，请检查"), []);
  const mention = { memberId: selected.memberId, start: 2, end: 5 };
  assert.equal(adjustRoomMentions("前 @小研", "前缀 @小研", [mention])[0].start, 3);
  assert.deepEqual(adjustRoomMentions("前 @小研", "前 @小", [mention]), []);
});

test("template provisioning resumes a partially initialized team with stable room and member identities", async () => {
  const provisioned = []; let fail = true;
  const deps = {
    async resolveProfile(_room, profile) { return { ...profile, workspacePolicy: { mode: "shared", integration: "artifact_only" } }; },
    async provision(_room, _profile, id) {
      if (provisioned.length === 1 && fail) { fail = false; throw new Error("模拟成员初始化失败"); }
      provisioned.push(id); return { sessionId: `managed-${id}`, cwd: root, managedByPiora: true, boundAt: Date.now(), status: "ready" };
    },
  };
  const value = { clientCreationId: randomUUID(), cwd: root, template: "project" };
  await assert.rejects(createManagedRoom(value, deps), /初始化失败/);
  const recoveredDraft = { ...value, agents: [
    { name: "阿策", role: "coordinator" },
    { name: "小研", role: "worker", roleDescription: "" },
    { name: "小审", role: "reviewer" },
  ] };
  const result = await createManagedRoom(recoveredDraft, deps);
  assert.equal(result.members.length, 3); assert.equal(new Set(provisioned).size, 3); assert.equal(provisioned.length, 3);
  assert.equal((await createManagedRoom(value, deps)).id, result.id); assert.equal(provisioned.length, 3);
  await assert.rejects(createManagedRoom({
    ...recoveredDraft, agents: recoveredDraft.agents.map((agent, index) => index === 1 ? { ...agent, name: "改过的成员" } : agent),
  }, deps), { code: "TEAM_REVISION_CONFLICT" });
  assert.equal(result.coordination.mode, "team");
  assert.equal(result.coordination.planApproval, "auto");
  const lead = result.members.find((member) => member.memberId === result.coordination.coordinatorMemberId).binding.sessionId;
  rooms.configureRoomCoordination(result.id, { mode: "team", coordinatorSessionId: lead, planApproval: "never", adaptiveReplan: false, requestedBy: lead });
  const retried = await createManagedRoom(value, deps);
  assert.equal(retried.coordination.planApproval, "never");
  assert.equal(retried.coordination.adaptiveReplan, false);
});

test("project team creation preserves custom members and workflow roles", async () => {
  const profiles = [];
  const result = await createManagedRoom({
    clientCreationId: randomUUID(),
    cwd: root,
    template: "project",
    agents: [
      { name: "总控", role: "coordinator" },
      { name: "架构", role: "planner" },
      { name: "前端", role: "worker" },
      { name: "质检", role: "reviewer" },
    ],
  }, {
    async resolveProfile(_room, profile) { return profile; },
    async provision(_room, profile, id) {
      profiles.push(profile);
      return { sessionId: `team-${id}`, cwd: root, managedByPiora: true, boundAt: Date.now(), status: "ready" };
    },
  });
  assert.equal(result.coordination.mode, "team");
  assert.equal(result.members.length, 4);
  assert.deepEqual(
    profiles.map((profile) => [profile.name, profile.role]),
    [["总控", "coordinator"], ["架构", "planner"], ["前端", "worker"], ["质检", "reviewer"]],
  );
});

test("an explicit project roster requires exactly one lead and valid member fields", async () => {
  const base = { clientCreationId: randomUUID(), cwd: root, template: "project" };
  const deps = {
    async resolveProfile() { assert.fail("invalid roster reached provisioning"); },
    async provision() { assert.fail("invalid roster reached provisioning"); },
  };
  for (const agents of [
    [], null, [{ name: "Reviewer", role: "reviewer" }],
    [{ name: "Lead A", role: "coordinator" }, { name: "Lead B", role: "coordinator" }],
    [{ name: "  ", role: "coordinator" }], [{ name: "Lead", role: "coordinator", roleDescription: 42 }],
  ]) {
    await assert.rejects(createManagedRoom({ ...base, agents }, deps), { code: "TEAM_INVALID_INPUT" });
  }
});

test("artifact downloads use copied content and membership authorization; paths cannot escape the artifact root", async () => {
  const r = room(); const actor = r.members[0].binding.sessionId;
  const artifact = rooms.publishRoomArtifact(r.id, actor, { kind: "report", name: "验收.md", summary: "检查", content: "验证内容" });
  const params = Promise.resolve({ id: r.id, artifactId: artifact.id });
  const response = await downloadArtifact(new Request(`http://localhost/api?sessionId=${actor}`), { params });
  assert.equal(response.status, 200); assert.equal(await response.text(), "验证内容");
  assert.match(response.headers.get("Content-Disposition"), /filename\*/);
  assert.equal((await downloadArtifact(new Request("http://localhost/api?sessionId=outsider"), { params })).status, 403);
  const outside = join(root, "outside.txt"); writeFileSync(outside, "private");
  assert.throws(() => roomArtifactDownload(join(r.paths.shared, "artifacts"), outside, "escape"), { code: "TEAM_INVALID_CONTEXT" });
});

test("custom groups need no predefined roles and keep owned sessions inside the group", async () => {
  const { getManagedRoomSessionIds } = await jiti.import("./room-session-visibility.ts");
  const profiles = [];
  const r = await createManagedRoom({
    clientCreationId: randomUUID(), cwd: root, template: "custom",
    agents: [{ name: "小林", roleDescription: "善于追问的写作搭档" }, { name: "小周" }],
  }, {
    async resolveProfile(_room, profile) { return profile; },
    async provision(_room, profile, id) {
      profiles.push(profile);
      return { sessionId: `chat-${id}`, cwd: root, managedByPiora: true, boundAt: Date.now(), status: "ready" };
    },
  });
  assert.equal(r.coordination.mode, "manual");
  assert.equal(profiles[0].roleDescription, "善于追问的写作搭档");
  for (const profile of profiles) {
    assert.equal(profile.workspacePolicy.mode, "shared");
    assert.equal(profile.systemPrompt, "");
    assert.equal(profile.toolPolicy.mode, "inherit");
  }
  const withReused = rooms.addRoomMember(r.id, { sessionId: "existing-chat", name: "已有聊天" });
  const hidden = getManagedRoomSessionIds([withReused]);
  assert.equal(hidden.size, 2);
  assert.equal(hidden.has("existing-chat"), false);
  const rebound = rooms.updateRoomMember(r.id, r.members[0].binding.sessionId, r.members[1].memberId, { sessionId: "another-existing-chat" });
  assert.equal(getManagedRoomSessionIds([rebound]).has("another-existing-chat"), false);
});

test("message API rejects non-members and malformed input without dispatching", async () => {
  const r = room();
  const post = (body) => postMessage(new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: r.id }) });
  assert.equal((await post(input(r, "x", { sessionId: "outsider" }))).status, 403);
  assert.equal((await post(input(r, "x", { mentions: {} }))).status, 400);
  assert.equal((await post(input(r, "x", { attachments: [null] }))).status, 400);
  assert.equal((await post(null)).status, 400);
});

test("attached files can be downloaded only through their room message and allowed file roots", async () => {
  const r = room(); const file = join(root, "attachment.txt"); writeFileSync(file, "附件内容"); allowFileRoot(root);
  const sent = await submitRoomMessage(r.id, input(r, "查看附件", { intent: "share", attachments: [{ name: "说明.txt", path: file }] }));
  const params = Promise.resolve({ id: r.id, messageId: sent.message.id, index: "0" });
  const response = await downloadAttachment(new Request(`http://localhost/api?sessionId=${r.members[0].binding.sessionId}`), { params });
  assert.equal(response.status, 200); assert.equal(await response.text(), "附件内容");
  assert.equal((await downloadAttachment(new Request("http://localhost/api?sessionId=outsider"), { params })).status, 403);
});

test("room submissions accept large path references and stream message downloads without raising artifact limits", async () => {
  const r = room();
  allowFileRoot(root);
  const path = join(root, "large.bin");
  writeFileSync(path, "streamed");
  const size = 101 * 1024 * 1024;
  truncateSync(path, size);
  const send = count => submitRoomMessage(r.id, input(r, "查看附件", {
    intent: "share", attachments: Array.from({ length: count }, () => ({ name: "large.bin", path })),
  }));
  const sent = await send(32);
  assert.equal(sent.message.attachments.length, 32);
  await assert.rejects(send(33), error => error.code === "TEAM_INPUT_TOO_LARGE" && /32.*100 MiB.*1 GiB/.test(error.message));
  const params = Promise.resolve({ id: r.id, messageId: sent.message.id, index: "31" });
  const response = await downloadAttachment(new Request(`http://localhost/api?sessionId=${r.members[0].binding.sessionId}`), { params });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), String(size));
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(first.value.byteLength < size);
  assert.equal(Buffer.from(first.value).subarray(0, 8).toString(), "streamed");
  await reader.cancel();
  assert.throws(() => roomArtifactDownload(root, path, "large.bin"), /50 MiB/);
});

test("failed stop stays durable and blocks queue advancement until restart confirms only its owned commands", async () => {
  const r = room();
  const first = await submitRoomMessage(r.id, input(r, "正在执行", { intent: "new_task" }));
  const queued = await submitRoomMessage(r.id, input(r, "下一件工作", { intent: "new_task" }));
  const runId = first.submission.teamRunId;
  const before = commands.size; const callsBefore = cancellationCalls.length;
  failCancellation = true;
  try {
    await assert.rejects(globalThis.__pioraTeamCoordinator.cancelRun(r.id, runId, "用户停止"), { code: "TEAM_INTERNAL_ERROR" });
  } finally { failCancellation = false; }
  const stopping = store.getTeamRun(r.id, runId);
  assert.equal(stopping.phase, "interrupted"); assert.ok(stopping.stopRequested.commandIds.length);
  assert.equal(listRoomSubmissions(r.id).find((item) => item.clientPromptId === queued.submission.clientPromptId).status, "queued");
  await assert.rejects(globalThis.__pioraTeamCoordinator.resumeRun(r.id, runId), { code: "TEAM_INVALID_TRANSITION" });
  await globalThis.__pioraTeamCoordinator.reconcile(r.id, runId, "manual");
  await globalThis.__pioraTeamCoordinator.onSessionCommandEvent({ type: "command_completed", commandId: stopping.stopRequested.commandIds[0], timestamp: Date.now() });
  assert.equal(store.getTeamRun(r.id, runId).revision, stopping.revision); assert.equal(commands.size, before);
  const restarted = new TeamCoordinatorService({ store, router });
  globalThis.__pioraTeamCoordinator = restarted;
  await restarted.recoverAll();
  assert.equal(store.getTeamRun(r.id, runId).phase, "cancelled");
  assert.equal(store.getTeamRun(r.id, runId).stopRequested, undefined);
  assert.ok(cancellationCalls.slice(callsBefore).every((id) => stopping.stopRequested.commandIds.includes(id)));
  const deadline = Date.now() + 5000;
  while (listRoomSubmissions(r.id).find((item) => item.clientPromptId === queued.submission.clientPromptId).status === "queued" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(listRoomSubmissions(r.id).find((item) => item.clientPromptId === queued.submission.clientPromptId).status, "delivered");
});
