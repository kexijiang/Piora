import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import sharp from "sharp";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url);
const { installImageContextPolicy } = await jiti.import("../image-context.ts");
const { sessionImageDirectory } = await jiti.import("./session-images.ts");
const { PromptInputEnrichment } = await jiti.import("../prompt-input-enrichment.ts");
const original = await sharp({ create: { width: 2100, height: 24, channels: 3, background: "#235582" } })
  .withMetadata().png().toBuffer();
const image = { type: "image", mimeType: "image/png", data: original.toString("base64") };
const storedName = createHash("sha256").update(original).digest("hex") + ".png";
const text = message => message.content.filter(b => b.type === "text").map(b => b.text).join("\n");

test("real SDK keeps the original file before image normalization and projects its path after reload", { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-image-prompt-"));
  const agentDir = join(root, "agent"), cwd = join(root, "workspace");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  let wrapper;
  t.after(async () => {
    await wrapper?.shutdownForFileMutation();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  await mkdir(agentDir);
  await mkdir(cwd);
  const { AgentSessionWrapper } = await jiti.import("../rpc-manager.ts");
  const requests = [];
  let hold;
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const start = async manager => {
    const services = await createAgentSessionServices({ cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        extensionFactories: [pi => pi.registerProvider("fixture", {
          api: "fixture", apiKey: "local", baseUrl: "https://unused.invalid",
          models: [{ id: "vision", name: "vision", reasoning: false, input: ["text", "image"], contextWindow: 128000, maxTokens: 100, cost }],
          streamSimple(_model, context) {
            requests.push(structuredClone(context.messages));
            const message = { role: "assistant", provider: "fixture", model: "vision", api: "fixture", stopReason: "stop",
              usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }, timestamp: Date.now(), content: [{ type: "text", text: "OK" }] };
            const stream = createAssistantMessageEventStream();
            queueMicrotask(async () => {
              if (hold) {
                hold.ready();
                await hold.gate;
              }
              stream.push({ type: "start", partial: message });
              stream.push({ type: "done", reason: "stop", message });
            });
            return stream;
          },
        })],
      } });
    const { session } = await createAgentSessionFromServices({ services, sessionManager: manager,
      model: services.modelRuntime.getModel("fixture", "vision"), tools: [] });
    installImageContextPolicy(session.agent, session);
    wrapper = new AgentSessionWrapper(session);
    wrapper.start();
    wrapper.beginExtensionBinding();
    await wrapper.waitUntilReady();
  };
  const send = async (message, images) => {
    const done = new Promise(resolve => {
      const off = wrapper.onEvent(event => {
        if (event.type === "prompt_done") { off(); resolve(); }
      });
    });
    await wrapper.send({ type: "prompt", message, images, source: "ui", clientPromptId: message });
    await done;
  };
  const manager = SessionManager.create(cwd, join(agentDir, "sessions"));
  await start(manager);
  await send("Use this poster", [image]);
  const file = manager.getSessionFile();
  const path = join(sessionImageDirectory(file), storedName);
  assert.deepEqual(await readFile(path), original);
  const first = requests.at(-1).find(message => message.role === "user");
  assert.ok(first.content.some(block => block.type === "image"));
  assert.ok(text(first).includes(JSON.stringify(path)));
  assert.equal(first.pioraImageFiles, undefined);
  await wrapper.shutdownForFileMutation();
  wrapper = undefined;
  const reopened = SessionManager.open(file);
  const saved = reopened.getBranch().find(entry => entry.message?.role === "user").message;
  assert.deepEqual(saved.pioraImageFiles, [{ storedName }]);
  assert.ok(saved.content.some(block => block.type === "image"));
  assert.ok(!text(saved).includes(storedName));
  assert.equal(saved.clientPromptId, "Use this poster");
  await start(reopened);
  await send("Now put it in a slide");
  const old = requests.at(-1).find(message => message.role === "user");
  assert.ok(text(old).includes(JSON.stringify(path)));
  assert.doesNotMatch(text(old), /attach it again/);
  assert.ok(!old.content.some(block => block.type === "image"));
  assert.deepEqual(await readdir(sessionImageDirectory(file)), [storedName]);

  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  hold = { ready: started.resolve, gate: release.promise };
  const active = send("Wait for more images");
  await started.promise;
  try {
    await wrapper.send({ type: "steer", source: "ui", message: "First in queue", images: [image] });
    await wrapper.send({ type: "follow_up", inputMode: "text", source: "ui", message: "Next in queue", images: [image] });
  } finally {
    hold = undefined;
    release.resolve();
  }
  await active;
  const queued = reopened.getBranch().filter(entry => entry.message?.role === "user").slice(-2).map(entry => entry.message);
  assert.deepEqual(queued.map(item => text(item).split("\n")[0]), ["First in queue", "Next in queue"]);
  assert.deepEqual(queued.map(item => item.pioraImageFiles), [[{ storedName }], [{ storedName }]]);
  assert.deepEqual(await readdir(sessionImageDirectory(file)), [storedName]);
});

test("legacy user attachments are recovered lazily, skipping room, tool and invalid input", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-image-legacy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = { sessionFile: join(root, "history.jsonl"), sessionId: "history" };
  const agent = {};
  installImageContextPolicy(agent, session);
  const old = { role: "user", content: [image] };
  const snapshot = structuredClone(old);
  const follow = { role: "user", content: "use it" };
  const excluded = [
    { role: "toolResult", content: [image] },
    { ...old, pioraImageFiles: [] },
    { role: "user", content: [{ ...image, data: "bad" }] },
  ];
  const skipped = await agent.transformContext([...excluded, follow]);
  assert.ok(!JSON.stringify(skipped).includes(storedName));
  await assert.rejects(readdir(sessionImageDirectory(session.sessionFile)), { code: "ENOENT" });
  const [projected] = await agent.transformContext([old, follow]);
  const path = join(sessionImageDirectory(session.sessionFile), storedName);
  assert.ok(text(projected).includes(JSON.stringify(path)));
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(old, snapshot);
});

test("queued metadata survives SDK block replacement and a visual sidecar without altering user text", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-image-queue-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = { sessionFile: join(root, "queued.jsonl"), sessionId: "queued" };
  const enrichment = new PromptInputEnrichment();
  const queued = { role: "user", content: [{ type: "text", text: "poster" }, image] };
  enrichment.run(value => value, () => enrichment.apply(queued), { ...session, images: [image] });
  assert.deepEqual(queued.pioraImageFiles, [{ storedName }]);
  queued.content = [{ type: "text", text: "poster" }, { ...image, data: "eA==" }];
  const agent = { transformContext: async ([message]) => [{ ...message, content: [{ type: "text", text: "visual summary" }] }] };
  installImageContextPolicy(agent, session);
  const [projected] = await agent.transformContext([queued]);
  assert.match(text(projected), /visual summary/);
  assert.ok(text(projected).includes(storedName));
  assert.equal(text(queued), "poster");
});
