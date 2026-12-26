import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const provider = "routing-test", backup = "routing-backup";
const overflow = "input too long, exceed max input length, max input length is 344064, current input length is 346131 [InferSrv.003002008.413] modelId: internal-alias-1214;";
const fixture = {};

export const modelRouting = {
  id: "model-routing",
  mode: "local-model-fixture",
  scope: "Electron model selector, composer, SDK, loopback OpenAI-compatible gateway and JSONL history",
  coverage: ["immediate send after model switch", "503 fallback and reload during recovery", "wrapped overflow with provider alias"],
  limits: ["real providers and credentials", "published desktop installer", "auxiliary title and reply-suggestion calls"],
  async prepare({ paths, directory, registerCleanup, report }) {
    const id = randomUUID(), cwd = join(directory, "project"), timestamp = new Date().toISOString();
    const sessions = join(paths.agent, "sessions", "--routing-fixture--");
    await mkdir(cwd);
    await mkdir(sessions, { recursive: true });
    await mkdir(join(paths.agent, "piora"), { recursive: true });
    const file = join(sessions, timestamp.replaceAll(":", "-") + "_" + id + ".jsonl");
    const rows = [
      { type: "session", version: 3, id, cwd, timestamp },
      { type: "model_change", id: "10000000", parentId: null, timestamp, provider, modelId: "A" },
      { type: "message", id: "10000001", parentId: "10000000", timestamp, message: { role: "user", content: "Routing test", timestamp: Date.now() } },
      { type: "message", id: "10000002", parentId: "10000001", timestamp, message: {
        role: "assistant", content: [{ type: "text", text: "Initial reply from A" }], timestamp: Date.now(), provider, model: "A",
        api: "openai-completions", stopReason: "stop", usage: { input: 5, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 9, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } },
      { type: "session_info", id: "10000003", parentId: "10000002", timestamp, name: "Routing test" },
    ];
    await writeFile(file, rows.map(JSON.stringify).join("\n") + "\n");
    Object.assign(fixture, { id, file, requests: [], gate: Promise.withResolvers() });
    report.fixture = fixture.evidence = { id, requests: fixture.requests };
    const server = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const model = body.model;
      const route = request.url.startsWith("/backup/") ? backup : provider;
      const input = JSON.stringify(body.messages);
      const tooLong = input.includes("OVERFLOW_855");
      fixture.requests.push({ route, path: request.url, model, tooLong,
        prompt: tooLong ? "OVERFLOW_855" : input.includes("FAILOVER_855") ? "FAILOVER_855" : "other",
        status: tooLong ? 500 : model !== "C" ? 503 : 200,
        ...(tooLong ? { reportedModelId: "internal-alias-1214" } : {}) });
      if (tooLong || model !== "C") {
        response.writeHead(tooLong ? 500 : 503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: tooLong ? overflow : "Service unavailable", type: "server_error" } }));
        return;
      }
      await fixture.gate.promise;
      if (response.destroyed) return;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const [delta, finish_reason] of [[{ role: "assistant", content: "RECOVERED_855" }, null], [{}, "stop"]]) {
        response.write("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000),
          model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
      }
      response.end("data: [DONE]\n\n");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    registerCleanup(() => new Promise(resolve => { fixture.gate.resolve(); server.closeAllConnections(); server.close(resolve); }));
    const channel = (path, ids) => ({
      api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/" + path + "/v1", apiKey: "local-fixture-only",
      models: ids.map(id => ({ id, name: "Routing " + id, reasoning: false, input: ["text"], contextWindow: 512000,
        maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
    });
    await writeFile(join(paths.agent, "models.json"), JSON.stringify({ providers: {
      [provider]: channel("primary", ["A", "B"]), [backup]: channel("backup", ["C"]),
    } }));
    await writeFile(join(paths.agent, "piora", "model-fallback.json"), JSON.stringify({ enabled: true }));
    const settings = join(paths.agent, "settings.json");
    await writeFile(settings, JSON.stringify({ ...JSON.parse(await readFile(settings, "utf8")), defaultProvider: provider,
      defaultModel: "A", enabledModels: [provider + "/*", backup + "/*"] }));
  },
  async run({ page, step, directory, waitUntil }) {
    const { id, file, requests, gate } = fixture;
    const surface = page.locator('[data-chat-surface][data-session-id="' + id + '"]');
    const trigger = surface.locator(".model-settings-trigger:not([data-permission-trigger])");
    const input = surface.locator("textarea").first();
    const send = surface.getByRole("button", { name: /^(Send|发送)$/ });
    const open = async () => {
      if (!await surface.isVisible()) await page.locator('[data-session-drag-id="' + id + '"]').click();
      await surface.waitFor();
      await waitUntil(async () => {
        const retry = surface.getByRole("button", { name: /^(Retry|重试)$/ });
        if (await surface.getByText(/会话加载超时|session.*timed out/i).isVisible() && await retry.isVisible()) await retry.click();
        return trigger.isVisible();
      }, "session and model catalog");
    };
    const shown = async model => (await trigger.textContent()).includes("Routing " + model);
    const history = async () => (await readFile(file, "utf8")).trim().split("\n").map(JSON.parse);
    const fallback = surface.locator("[data-model-fallback]");
    try {
      await step("warm-dev-routes", async () => {
        // Keep cold Next compilation out of the composer's finite hydration window.
        await page.evaluate(async sid => {
          // Isolate chat inference from the separate reply extraction model.
          localStorage.setItem("piora-reply-suggestions-settings-v1", JSON.stringify({
            version: 1, enabled: false, model: null, systemPrompt: "Disabled in model routing fixture",
          }));
          window.dispatchEvent(new Event("piora:reply-suggestions-settings"));
          for (const route of [
            "/api/sessions/" + sid + "?view=chat&deferThinking=1&deferMedia=1&deferPayloads=1&includeCompacted=1",
            "/api/sessions/" + sid + "/state?view=chat&include=bundle&timingSource=tail",
            "/api/agent/" + sid, "/api/agent/" + sid + "/workflow", "/api/agent/" + sid + "/browser-wait",
            "/api/agent/" + sid + "/changes", "/api/sessions/" + sid + "/submissions?view=operations&offset=0&scope=chat",
          ]) {
            const response = await fetch(route);
            if (!response.ok) throw new Error("Warmup failed " + route + " " + response.status);
            await response.text();
          }
        }, id);
        await open();
        await surface.getByText("Initial reply from A", { exact: true }).first().waitFor();
        // Let Next finish the first lazy chat load before exercising the selector.
        await page.reload({ waitUntil: "domcontentloaded" });
      });
      await step("select-B-and-send-immediately", async () => {
        await open();
        await waitUntil(() => shown("A"), "A shown");
        await surface.getByText("Initial reply from A", { exact: true }).first().waitFor();
        await input.fill("FAILOVER_855");
        const currentProvider = page.locator('.model-settings-provider-toggle[aria-current="true"]');
        // The desktop tooltip temporarily removes the title on hover.
        const choice = page.getByRole("menuitemradio", { name: "Routing B", exact: true });
        await waitUntil(async () => {
          if (await trigger.getAttribute("aria-expanded") === "false") await trigger.click();
          if (!await currentProvider.isVisible()) return false;
          if (await currentProvider.getAttribute("aria-expanded") === "false") await currentProvider.click();
          return choice.isVisible();
        }, "B in active provider");
        fixture.evidence.picker = { provider: await currentProvider.innerText(), label: await choice.innerText() };
        assert.deepEqual(fixture.evidence.picker, { provider, label: "Routing B" });
        await choice.click();
        await send.click();
        await waitUntil(() => requests.some(request => request.model === "C"), "C receives continuation");
        const entries = await history();
        const prompt = entries.findIndex(entry => entry.message?.role === "user" && JSON.stringify(entry.message.content).includes("FAILOVER_855"));
        assert.ok(prompt > 0);
        const selected = entries.slice(0, prompt).findLast(entry => entry.type === "model_change");
        fixture.evidence.selected = { provider: selected.provider, modelId: selected.modelId };
        assert.deepEqual(fixture.evidence.selected, { provider, modelId: "B" });
        assert.deepEqual(requests.map(r => r.route + "/" + r.model), [provider + "/B", backup + "/C"]);
        await waitUntil(() => shown("C"), "C selected");
        await fallback.waitFor();
        assert.match(await fallback.textContent(), /routing-test\/B.*503.*routing-backup\/C/);
      });
      await step("reconnect-and-recover", async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await open();
        await waitUntil(() => shown("C"), "C after reconnect");
        await fallback.waitFor();
        gate.resolve();
        await surface.getByText("RECOVERED_855", { exact: true }).first().waitFor();
        await waitUntil(() => trigger.isEnabled(), "prompt settled");
        assert.equal(await fallback.count(), 1);
        assert.equal(await surface.locator("[data-model-change]").count(), 1);
        assert.equal((await history()).filter(entry => entry.message?.role === "user" && JSON.stringify(entry.message.content).includes("FAILOVER_855")).length, 1);
        await page.screenshot({ path: join(directory, "model-fallback.png") });
      });
      await step("C-overflow-alias-and-history", async () => {
        await input.fill("OVERFLOW_855");
        await send.click();
        await surface.locator("[data-provider-model]").waitFor();
        await waitUntil(() => trigger.isEnabled(), "overflow settled");
        await page.reload({ waitUntil: "domcontentloaded" });
        await open();
        await surface.locator("[data-provider-model]").waitFor();
        assert.match(await surface.locator("[data-request-model]").last().textContent(), /routing-backup\/C/);
        assert.match(await surface.locator("[data-provider-model]").textContent(), /internal-alias-1214/);
        fixture.evidence.error = {
          request: await surface.locator("[data-request-model]").last().textContent(),
          reported: await surface.locator("[data-provider-model]").textContent(),
        };
        assert.deepEqual(requests.map(r => r.model), ["B", "C", "C"]);
        assert.deepEqual(requests.map(r => r.route), [provider, backup, backup]);
        assert.deepEqual(requests.map(r => r.status), [503, 200, 500]);
        assert.deepEqual(requests.map(r => r.prompt), ["FAILOVER_855", "FAILOVER_855", "OVERFLOW_855"]);
        assert.equal((await history()).filter(entry => entry.customType === "piora-model-fallback").length, 1);
        assert.equal(await shown("C"), true);
        await page.screenshot({ path: join(directory, "model-error.png") });
      });
    } finally {
      gate.resolve();
      await writeFile(join(directory, "requests.json"), JSON.stringify(requests, null, 2));
    }
  },
};
