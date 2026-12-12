import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-fast-router-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { parseRoomRouteDecision, pickAutoRouterModel } = await jiti.import("./fast-router.ts");
const { submitRoomMessage, listRoomSubmissions, startRoomIntakeTask } = await jiti.import("../room-submissions.ts");
const { resetRoomActiveControlForTests } = await jiti.import("./active-control.ts");

const commands = new Map();
const listeners = new Map();
globalThis.__pioraSessionMessageRouter = {
  async dispatchSessionMessage(input) {
    const existing = [...commands.values()].find((cmd) => cmd.idempotencyKey === input.idempotencyKey);
    if (existing) return existing;
    const command = { ...input, commandId: randomUUID(), status: "queued" };
    commands.set(command.commandId, command);
    return command;
  },
  async getCommand(id) { return commands.get(id); },
  subscribeEvents(sessionId, listener) {
    const set = listeners.get(sessionId) ?? new Set();
    set.add(listener);
    listeners.set(sessionId, set);
    return () => set.delete(listener);
  },
  async cancelCommand(id) {
    const cmd = commands.get(id);
    if (cmd) cmd.status = "cancelled";
  },
  async abortSessionRun() { return { accepted: true, status: "idle" }; },
};

test.after(() => {
  resetRoomActiveControlForTests();
  delete globalThis.__pioraSessionMessageRouter;
  delete globalThis.__pioraRoomSubmissionFlights;
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

function createThreeMemberRoom() {
  let r = rooms.createRoom({ name: "路由测试群", creator: { sessionId: randomUUID(), name: "阿策", role: "coordinator", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小研", role: "worker", instructions: "研究与分析", cwd: root });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小审", role: "reviewer", instructions: "评审与挑刺", cwd: root });
  return ensureRoomSessionIsolation(r.id);
}

test("pickAutoRouterModel honors explicit routerModel, prefers same-provider fast model, then falls back to default", () => {
  const models = [
    { provider: "anthropic", id: "claude-sonnet-4" },
    { provider: "anthropic", id: "claude-haiku-4" },
    { provider: "google", id: "gemini-2.5-pro" },
    { provider: "google", id: "gemini-2.5-flash-lite" },
  ];
  assert.deepEqual(
    pickAutoRouterModel(models, { explicitRouterModel: { provider: "google", modelId: "gemini-2.5-pro" }, defaultModel: models[0] }),
    models[2],
  );
  assert.deepEqual(
    pickAutoRouterModel(models, { defaultModel: models[0] }),
    models[1],
  );
  assert.deepEqual(
    pickAutoRouterModel(models, { defaultModel: models[2] }),
    models[3],
  );
  assert.deepEqual(
    pickAutoRouterModel([{ provider: "openai", id: "gpt-custom" }], { defaultModel: { provider: "openai", id: "gpt-custom" } }),
    { provider: "openai", id: "gpt-custom" },
  );
});

test("parseRoomRouteDecision validates modes, strips unknown memberIds, and bounds multi-targets to 3", () => {
  const r = createThreeMemberRoom();
  const [m0, m1, m2] = r.members.map((m) => m.memberId);

  assert.deepEqual(
    parseRoomRouteDecision(`\`\`\`json\n{"mode":"direct","memberIds":["${m1}","hallucinated"],"reason":"小研最合适"}\n\`\`\``, r),
    { mode: "direct", memberIds: [m1], reason: "小研最合适" },
  );
  assert.deepEqual(
    parseRoomRouteDecision(JSON.stringify({ mode: "parallel", memberIds: [m0, m1, m2, m0], reason: "各自视角", promptHint: "别重复" }), r),
    { mode: "parallel", memberIds: [m0, m1, m2], reason: "各自视角", promptHint: "别重复" },
  );
  assert.deepEqual(
    parseRoomRouteDecision(JSON.stringify({ mode: "silent", memberIds: [m0], reason: "纯致谢" }), r),
    { mode: "silent", memberIds: [], reason: "纯致谢" },
  );
  assert.throws(() => parseRoomRouteDecision(JSON.stringify({ mode: "direct", memberIds: ["unknown"], reason: "x" }), r));
  assert.throws(() => parseRoomRouteDecision(JSON.stringify({ mode: "invalid", memberIds: [m0], reason: "x" }), r));
  const task = { mode: "team_task", memberIds: [], reason: "用户明确要求执行" };
  const team = { ...r, coordination: { ...r.coordination, mode: "team" } };
  assert.deepEqual(parseRoomRouteDecision(JSON.stringify(task), team, true), task);
  assert.throws(() => parseRoomRouteDecision(JSON.stringify(task), team), /不能自动发起/);
});

test("a named group falls back once to the current coordinator on malformed routing; cancellation never dispatches", async () => {
  const r = createThreeMemberRoom();
  const { linkNewRoster } = await jiti.import("../identities/room-links.ts");
  const { saveIdentity } = await jiti.import("../identities/store.ts");
  const actor = r.members[0].binding.sessionId;
  linkNewRoster(r.id, r.members.map(m => m.memberId), r.members.map(m => saveIdentity({ name: m.profile.name, tone: "iris" })));
  const input = { sessionId: actor, content: "请整理重点", clientPromptId: randomUUID() };
  const services = { route: async () => { throw new Error("bad JSON"); } };
  const first = await submitRoomMessage(r.id, input, services);
  assert.equal(first.submission.status, "delivered");
  assert.equal(first.submission.commandIds.length, 1);
  assert.equal(commands.get(first.submission.commandIds[0]).targetSessionId, actor);
  assert.deepEqual((await submitRoomMessage(r.id, input, services)).submission.commandIds, first.submission.commandIds);
  const stopped = await submitRoomMessage(r.id, { ...input, clientPromptId: randomUUID() }, {
    route: async () => { throw new DOMException("Stopped", "AbortError"); },
  });
  assert.deepEqual(stopped.submission.commandIds, []);
});

test("Fast Router direct & parallel modes dispatch cleanly without verbose system assessment spam", async () => {
  const r = createThreeMemberRoom();
  const [m0, m1, m2] = r.members;
  let routeCalls = 0;

  // Direct route to 1 member
  const direct = await submitRoomMessage(r.id, {
    sessionId: m0.binding.sessionId,
    clientPromptId: randomUUID(),
    content: "帮我查一下这个报错原因",
  }, {
    route: async () => { routeCalls += 1; return { mode: "direct", memberIds: [m1.memberId], reason: "小研擅长排查" }; },
  });
  assert.equal(routeCalls, 1);
  assert.equal(direct.submission.status, "delivered");
  assert.equal(direct.submission.routeDecision?.mode, "direct");
  assert.equal(direct.submission.commandIds.length, 1);
  assert.equal(commands.get(direct.submission.commandIds[0]).targetSessionId, m1.binding.sessionId);
  // Must NOT post the old multi-line system self-assessment dump
  assert.equal(rooms.listRoomMessages(r.id).filter((msg) => msg.correlationId?.startsWith(`room-selection:${direct.message.id}`)).length, 0);

  // Parallel route to 2 members
  const parallel = await submitRoomMessage(r.id, {
    sessionId: m0.binding.sessionId,
    clientPromptId: randomUUID(),
    content: "大家怎么看这个方案？",
  }, {
    route: async () => ({ mode: "parallel", memberIds: [m1.memberId, m2.memberId], reason: "多视角讨论", promptHint: "分别从研发与评审角度回应" }),
  });
  assert.equal(parallel.submission.status, "delivered");
  assert.equal(parallel.submission.commandIds.length, 2);
  const targets = parallel.submission.commandIds.map((id) => commands.get(id).targetSessionId);
  assert.deepEqual(new Set(targets), new Set([m1.binding.sessionId, m2.binding.sessionId]));
  assert.match(commands.get(parallel.submission.commandIds[0]).content, /分别从研发与评审角度回应/);
  assert.equal(commands.get(parallel.submission.commandIds[0]).roomContext.suppressAutomaticHandoffs, true);
});

test("Fast Router silent mode records message without waking any member and blocks startRoomIntakeTask", async () => {
  const r = createThreeMemberRoom();
  const [m0] = r.members;
  const before = commands.size;
  const silent = await submitRoomMessage(r.id, {
    sessionId: m0.binding.sessionId,
    clientPromptId: randomUUID(),
    content: "收到，谢谢！",
  }, {
    route: async () => ({ mode: "silent", memberIds: [], reason: "纯致谢无需回复" }),
  });
  assert.equal(silent.submission.status, "delivered");
  assert.equal(silent.submission.routeDecision?.mode, "silent");
  assert.equal(commands.size, before);
  await assert.rejects(startRoomIntakeTask(r.id, m0.binding.sessionId, silent.message.id, "误创建"), { code: "TEAM_INVALID_CONTEXT" });
});

test("Fast Router relay executes members sequentially and passes prior output forward", async () => {
  const r = createThreeMemberRoom();
  const [m0, m1, m2] = r.members;
  const order = [];
  const origDispatch = globalThis.__pioraSessionMessageRouter.dispatchSessionMessage;
  globalThis.__pioraSessionMessageRouter.dispatchSessionMessage = async (input) => {
    const cmd = await origDispatch(input);
    order.push({ sessionId: input.targetSessionId, content: input.content });
    const member = rooms.getRoom(r.id).members.find((m) => m.binding.sessionId === input.targetSessionId);
    queueMicrotask(() => {
      rooms.appendRoomMessage(r.id, {
        authorKind: "session",
        authorId: member.binding.sessionId,
        authorName: member.profile.name,
        content: `${member.profile.name}的产出结果`,
        replyTo: input.roomContext.messageId,
      });
      cmd.status = "completed";
      for (const listener of listeners.get(input.targetSessionId) ?? []) {
        listener({ type: "command_completed", commandId: cmd.commandId, sessionId: input.targetSessionId, timestamp: Date.now(), cursor: 1 });
      }
    });
    return cmd;
  };
  try {
    const relay = await submitRoomMessage(r.id, {
      sessionId: m0.binding.sessionId,
      clientPromptId: randomUUID(),
      content: "先让小研调研，再让小审评审",
    }, {
      route: async () => ({ mode: "relay", memberIds: [m1.memberId, m2.memberId], reason: "先研后审", promptHint: "按顺序交接" }),
    });
    assert.equal(relay.submission.status, "delivered");
    assert.equal(order.length, 2);
    assert.equal(order[0].sessionId, m1.binding.sessionId);
    assert.equal(order[1].sessionId, m2.binding.sessionId);
    assert.match(order[1].content, /小研的产出结果/);
    const saved = listRoomSubmissions(r.id).find((item) => item.clientPromptId === relay.submission.clientPromptId);
    assert.equal(saved.commandIds.length, 2);
  } finally {
    globalThis.__pioraSessionMessageRouter.dispatchSessionMessage = origDispatch;
  }
});

test("configureRoomCoordination persists and clears optional routerModel", () => {
  const r = createThreeMemberRoom();
  const updated = rooms.configureRoomCoordination(r.id, {
    mode: "manual",
    routerModel: { provider: "google", modelId: "gemini-2.5-flash" },
    requestedBy: r.members[0].binding.sessionId,
  });
  assert.deepEqual(updated.coordination.routerModel, { provider: "google", modelId: "gemini-2.5-flash" });
  assert.deepEqual(rooms.getRoom(r.id).coordination.routerModel, { provider: "google", modelId: "gemini-2.5-flash" });

  const cleared = rooms.configureRoomCoordination(r.id, {
    mode: "manual",
    routerModel: null,
    requestedBy: r.members[0].binding.sessionId,
  });
  assert.equal(cleared.coordination.routerModel, null);
});
