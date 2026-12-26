import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export const query = String.raw`使用 repo-doc-author 技能，生成关于“一句直达”的文档。

背景与定义：
“一句直达”指云侧下发报文里 directives 所包含的一条条指令。

要求：
- 分析并生成“一句直达”相关文档。
- 每个大的垂域可以拆分为子文档。
- 垂域划分参考 D:\workspace\AgentWorkSpaces\docs\analysis\watch-intent-implementation-inventory.md。

验收标准：
- 文档准确说明“一句直达”的定义与实现。
- 子文档划分与参考文件中的垂域划分一致。`;
const answer = "已收到完整的多行任务，参考文件名为 watch-intent-implementation-inventory.md。";
const provider = "new-task-test";
const requests = [];

export const multilineNewTask = {
  id: "multiline-new-task",
  mode: "local-model-fixture",
  scope: "New task launcher through Electron, the SDK and a local streaming endpoint",
  coverage: ["Multiline Chinese text, curly quotes, lists and a Windows path", "Reload saved conversation"],
  limits: ["No external credentials, internal skill execution or user project files"],
  async prepare({ paths, registerCleanup, report }) {
    requests.length = 0;
    const server = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const user = body.messages?.findLast(m => m.role === "user");
      const text = Array.isArray(user?.content) ? user.content.map(b => b.text).join("") : user?.content;
      if (text?.includes("repo-doc-author")) requests.push(text);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const [delta, finish_reason] of [[{ role: "assistant", content: answer }, null], [{}, "stop"]]) {
        response.write("data: " + JSON.stringify({ id: "multiline", object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
      }
      response.end("data: [DONE]\n\n");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    registerCleanup(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    report.fixture = { provider, requests };
    await mkdir(paths.agent, { recursive: true });
    await writeFile(join(paths.agent, "models.json"), JSON.stringify({ providers: { [provider]: {
      api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "fixture-only",
      models: [{ id: "local", name: "Local test", reasoning: false, input: ["text"], contextWindow: 128000,
        maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    } } }));
    const settings = join(paths.agent, "settings.json");
    await writeFile(settings, JSON.stringify({ ...JSON.parse(await readFile(settings, "utf8")), defaultProvider: provider,
      defaultModel: "local", enabledModels: [provider + "/*"] }));
  },
  async run({ page, step, directory }) {
    const launcher = page.getByRole("main", { name: /^(Start a new task|开始新任务)$/ });
    await step("submit-multiline-task", async () => {
      await page.evaluate(() => {
        localStorage.setItem("piora-reply-suggestions-settings-v1", JSON.stringify({
          version: 1, enabled: false, model: null, systemPrompt: "Disabled in test",
        }));
        window.dispatchEvent(new Event("piora:reply-suggestions-settings"));
      });
      if (!await launcher.isVisible()) await page.getByRole("button", { name: /^(New chat|新对话)$/ }).first().click();
      const input = launcher.locator("textarea").first();
      await input.fill(query);
      assert.equal(await input.inputValue(), query);
      await launcher.getByRole("button", { name: /^(Send|发送)$/ }).click();
      await page.locator("[data-chat-surface]").getByText(answer, { exact: true }).first().waitFor();
      assert.ok(requests.includes(query), "the model must receive the full original query");
    });
    await step("verify-after-reload", async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      const surface = page.locator("[data-chat-surface]:visible").first();
      await surface.getByText(answer, { exact: true }).first().waitFor();
      assert.ok((await surface.innerText()).includes("repo-doc-author"));
      assert.equal(requests.filter(text => text === query).length, 1);
      await surface.screenshot({ path: join(directory, "859.png") });
    });
  },
};
