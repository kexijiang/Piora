import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const sessionId = randomUUID();
const title = "Interactive bill fixture";
const card = { version: 1, title, summary: "Split the bill", display: "table",
  fields: [{ id: "people", kind: "number", label: "People", min: 1, max: 10, initial: 4, step: 1 }],
  rows: [{ label: "Each", operation: "divide", args: [120, "people"], unit: "USD" }],
  actions: ["refresh", "save"], activity: { kind: "orbit", speed: "people", shape: "circle" } };

export const intelligentUi = {
  id: "intelligent-ui",
  mode: "local-model-fixture",
  scope: "Development Electron, real session approvals and SDK workspace tools with a synthetic local conversation",
  coverage: ["load defaults", "preview and apply local data", "deny, retry and approve one immutable save", "restore after reload", "follow up with restored inputs"],
  limits: ["commercial model services", "packaged builds", "other operating systems"],
  async prepare({ paths, directory, report, registerCleanup }) {
    const workspace = join(directory, "bill");
    const sessions = join(paths.agent, "sessions", "--bill--");
    const policy = join(paths.agent, "piora", "tool-permissions");
    for (const path of [workspace, sessions, policy]) await mkdir(path, { recursive: true });
    const timestamp = new Date().toISOString();
    const provider = "local-bill";
    const model = "bill";
    const server = createServer(async (request, response) => {
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const prompt = JSON.stringify(body.messages?.findLast(message => message.role === "user")?.content);
        const followUp = body.tools?.length && prompt?.includes("How many people are sharing now?");
        const correct = prompt?.includes("Current values edited") && prompt.replaceAll("\\", "").includes('"people":6');
        const content = followUp ? correct ? "Six people are sharing." : "No updated bill."
          : prompt?.includes("assistantText") ? '{"groups":[]}' : "[]";
        if (followUp) report.fixture.observedInputs = correct;
        const completion = { id: "bill-fixture", object: "chat.completion", model, created: Math.floor(Date.now() / 1000) };
        const message = { role: "assistant", content };
        if (!body.stream) {
          response.writeHead(200, { "Content-Type": "application/json" });
          return response.end(JSON.stringify({ ...completion, choices: [{ index: 0, message, finish_reason: "stop" }] }));
        }
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const [delta, finish_reason] of [[message, null], [{}, "stop"]]) {
          response.write("data: " + JSON.stringify({ ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
        }
        response.end("data: [DONE]\n\n");
      } catch {
        response.writeHead(400);
        response.end();
      }
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    registerCleanup(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const entries = [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: workspace },
      { type: "message", id: "00000001", parentId: null, timestamp, message: { role: "user", timestamp: 100, content: title } },
      { type: "message", id: "00000002", parentId: "00000001", timestamp, message: { role: "assistant", timestamp: 101,
        content: [{ type: "text", text: "Split 120 USD.\n\n```piora-ui\n" + JSON.stringify(card) + "\n```\n\nPer person." }],
        provider, model, api: "openai-completions", stopReason: "stop", usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
          cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 } } } },
      { type: "session_info", id: "00000003", parentId: "00000002", timestamp, name: "Interactive bill acceptance" },
    ];
    const json = (file, data) => writeFile(file, JSON.stringify(data));
    await writeFile(join(sessions, sessionId + ".jsonl"), entries.map(row => JSON.stringify(row)).join("\n") + "\n");
    await json(join(policy, sessionId + ".json"), { schemaVersion: 2, mode: "ask", revision: 1 });
    await json(join(paths.agent, "piora", "laboratory.json"), { planGoalEnabled: true, intelligentUiEnabled: true });
    await json(join(workspace, "piora-input.json"), { people: 6 });
    await json(join(paths.agent, "models.json"), { providers: { [provider]: {
      api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture",
      models: [{ id: model, name: "Local bill", input: ["text"], reasoning: false, contextWindow: 128000, maxTokens: 4096 }],
    } } });
    const settingsPath = join(paths.agent, "settings.json");
    await json(settingsPath, { ...JSON.parse(await readFile(settingsPath, "utf8")), defaultProvider: provider, defaultModel: model });
    report.fixture = { sessionId, workspace, reply: "pre-recorded" };
  },
  async run({ page, step, directory, reload, screenshot }) {
    const workspace = join(directory, "bill");
    const copies = async () => (await readdir(workspace)).filter(name => name.startsWith("piora-card-"));
    const region = page.getByRole("region", { name: title });
    const people = region.getByRole("spinbutton", { name: "People" });
    const button = name => region.getByRole("button", { name });
    const open = async () => {
      if (!await region.isVisible()) await page.locator('[data-session-drag-id="' + sessionId + '"]').click();
      await people.waitFor();
    };
    await step("load-interactive-bill", async () => {
      await open();
      await region.getByText("30 USD").waitFor();
    });
    await step("preview-before-applying-project-data", async () => {
      await button(/读取项目数据|Read project data/).click();
      await button(/应用新参数|Apply new values/).waitFor();
      assert.equal(await people.inputValue(), "4");
      await button(/应用新参数|Apply new values/).click();
      assert.equal(await people.count(), 1, "applying values must not duplicate the form controls");
      assert.equal(await people.inputValue(), "6");
      await region.getByText("20 USD").waitFor();
    });
    await step("deny-workspace-write", async () => {
      await button(/另存 JSON 副本|Save a JSON copy/).click();
      await page.getByRole("button", { name: /^(拒绝|Deny)$/ }).click();
      await button(/^(重试|Retry)$/).waitFor();
      assert.deepEqual(await copies(), []);
    });
    await step("allow-one-workspace-write", async () => {
      await button(/^(重试|Retry)$/).click();
      await page.getByRole("button", { name: /^(允许本次|Allow once)$/ }).click();
      await region.getByText(/piora-card-.*\.json/).waitFor();
      const names = await copies();
      assert.equal(names.length, 1);
      const result = JSON.parse(await readFile(join(workspace, names[0]), "utf8"));
      assert.equal(result.results[0].value, 20);
      await screenshot("approved-bill.png");
    });
    await step("restore-values", async () => {
      await reload();
      await open();
      await region.getByText("20 USD").waitFor();
      assert.equal(await people.inputValue(), "6");
      assert.equal((await copies()).length, 1);
    });
    await step("ask-about-updated-values", async () => {
      await page.locator("textarea").first().fill("How many people are sharing now?");
      await page.getByRole("button", { name: /^(Send|发送)$/ }).click();
      await page.getByText("Six people are sharing.", { exact: true }).first().waitFor();
    });
  },
};
