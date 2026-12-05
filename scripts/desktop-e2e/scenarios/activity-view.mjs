import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const provider = "activity-fixture";
const model = "sidebar";
const questionTool = "activity_fixture_question";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const records = [
  ["检查设置页布局", "Piora", "检查设置页在宽窗口下的布局。", "approve"],
  ["验证 Android 构建", "移动端", "验证 Android 构建并记录结果。", "hold"],
  ["补充调试环境", "移动端", "请先确认使用哪个测试环境。", "input"],
  ["更新交互截图", "Piora", "更新交互截图前先请求批准。", "approve"],
  ["整理本周反馈", "文档", "整理本周收集的反馈。", "hold"],
  ["复核发布文件", "文档", "检查发布文件并记录差异。", "hold"],
  ["对照侧栏截图", "Piora", "核对侧栏截图和实际布局。", "hold"],
  ["检查移动端主题", "移动端", "验证移动端主题切换。", "hold"],
  ["侧栏滚动优化", "Piora", "继续检查滚动。", "history", 1],
  ["更新截图说明", "文档", "继续更新说明。", "history", 1],
  ["润色发布说明", "Piora", "继续整理发布说明。", "history", 2],
];
let fixture;

async function prepareActivity({ paths, directory, registerCleanup, report }) {
  fixture = { sessions: [], holds: [], requests: [] };
  const sessionDir = join(paths.agent, "sessions", "--activity-view--");
  const permissionDir = join(paths.agent, "piora", "tool-permissions");
  const questionExtension = join(directory, "activity-question.ts");
  await mkdir(sessionDir, { recursive: true });
  await mkdir(permissionDir, { recursive: true });
  await writeFile(questionExtension, `export default function(api) {
  api.registerTool({
    name: ${JSON.stringify(questionTool)},
    label: "Activity QA question",
    description: "Open a question card for the activity view test.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_id, _params, signal, _onUpdate, context) {
      const result = await context.ui.requestUserInput("确认调试环境", undefined, [
        { id: "environment", kind: "text", question: "请输入调试环境名称。", required: true },
      ], { signal, timeout: 300000 });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  });
}
`);
  for (const [name, project, prompt, action, age = 0] of records) {
    const id = randomUUID();
    const cwd = join(directory, "projects", project);
    await mkdir(cwd, { recursive: true });
    const clock = new Date();
    clock.setDate(clock.getDate() - age);
    const timestamp = clock.toISOString();
    const file = join(sessionDir, `${timestamp.replaceAll(":", "-")}_${id}.jsonl`);
    const approvalPath = join(cwd, `approved-${id}.txt`);
    const entries = [
      { type: "session", version: 3, id, cwd, timestamp },
      { type: "model_change", id: "20000000", parentId: null, timestamp, provider, modelId: model },
      { type: "message", id: "20000001", parentId: "20000000", timestamp, message: { role: "user", content: "准备开始核对。", timestamp: +clock } },
      { type: "message", id: "20000002", parentId: "20000001", timestamp, message: { role: "assistant", content: [{ type: "text", text: `${name}的清单已经准备好。` }], provider, model, api: "openai-completions", stopReason: "stop", timestamp: +clock, usage } },
      { type: "session_info", id: "20000003", parentId: "20000002", timestamp, name },
    ];
    await writeFile(file, entries.map(JSON.stringify).join("\n") + "\n");
    if (action === "approve") await writeFile(join(permissionDir, id + ".json"), JSON.stringify({ schemaVersion: 2, mode: "ask", revision: 1 }));
    fixture.sessions.push({ id, name, prompt, action, approvalPath, file });
  }

  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const conversation = JSON.stringify(body.messages);
      const session = fixture.sessions.find(item => conversation.includes(item.prompt));
      if (!session || body.model !== model) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: "No activity fixture matches the request" } }));
        return;
      }
      const afterTool = body.messages.some(message => message.role === "tool");
      fixture.requests.push({ session: session.id, action: session.action, afterTool });
      assert.ok(fixture.requests.length <= 20, "activity fixture request overflow");
      const emit = (delta, finish = null) => response.write("data: " + JSON.stringify({
        id: "activity-" + session.id, object: "chat.completion.chunk", created: 1, model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      }) + "\n\n");
      const end = finish => { emit({}, finish); response.end("data: [DONE]\n\n"); };
      const call = (name, args) => {
        emit({ role: "assistant", tool_calls: [{ index: 0, id: "activity-tool", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
        end("tool_calls");
      };
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      if (afterTool) { emit({ role: "assistant", content: "已收到结果。" }); end("stop"); }
      else if (session.action === "approve") {
        emit({ role: "assistant", content: "已核对页面，准备写入测试记录。" });
        call("write", { path: session.approvalPath, content: "Approved activity fixture" });
      } else if (session.action === "input") {
        call(questionTool, {});
      } else {
        emit({ role: "assistant", content: "正在执行回归，" });
        const hold = { id: session.id, released: false, closed: false, release() {
          if (this.released || this.closed) return;
          this.released = true;
          emit({ content: "测试已经完成。" });
          end("stop");
        } };
        response.on("close", () => { hold.closed = true; });
        fixture.holds.push(hold);
      }
    } catch (error) {
      if (!response.headersSent) response.writeHead(500);
      response.end(error.message);
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  registerCleanup(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  await writeFile(join(paths.agent, "models.json"), JSON.stringify({ providers: { [provider]: {
    api: "openai-completions", apiKey: "fixture-local-only", baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: [{ id: model, name: "Activity QA", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));
  const settingsPath = join(paths.agent, "settings.json");
  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  await writeFile(settingsPath, JSON.stringify({
    ...settings,
    extensions: [...settings.extensions, questionExtension],
    defaultProvider: provider,
    defaultModel: model,
    enabledModels: [`${provider}/${model}`],
  }));
  report.fixture = { mode: "synthetic histories; real SDK sessions with a deterministic loopback provider", sessions: fixture.sessions.map(({ id, name, action }) => ({ id, name, action })) };
}

export const activityView = {
  id: "activity-view",
  mode: "local-model-fixture",
  scope: "Windows Electron UI, live Piora sessions, permissions and activity polling, real history and settings CSS",
  coverage: ["button and shortcut", "opening chats with concurrent sessions", "approval and question states", "options and unread", "settings typography and reload"],
  limits: ["local scripted provider", "non-default DPI and narrow widths use Chromium viewport emulation when native size is unavailable"],
  prepare: prepareActivity,
  async run({ page, step, waitUntil, reload, directory }) {
    const toggle = page.getByRole("button", { name: /^(活动视图|Activity view)$/ });
    const options = page.getByRole("button", { name: /^(活动视图选项|Activity view options)$/ });
    const roomSection = page.getByRole("region", { name: /^(群聊|Group chats|Groups)$/ });
    const activity = item => page.locator(`[data-activity-session="${item.id}"]`);
    const surface = item => page.locator(`[data-chat-surface][data-session-id="${item.id}"]`);
    const item = fixture.sessions[0];
    const send = item => surface(item).getByRole("button", { name: /^(发送|Send)$/ });
    const approve = item => surface(item).getByRole("button", { name: /^(允许本次|Allow once)$/i }).first();
    const allActive = fixture.sessions.filter(item => item.action !== "history");
    const evidence = { state: [], measurements: [] };
    const checkState = async (item, pattern) => waitUntil(async () =>
      await activity(item).isVisible() && pattern.test(await activity(item).getAttribute("aria-label") ?? ""), item.name + " activity status");
    const select = async item => {
      await activity(item).click();
      await surface(item).waitFor();
      assert.equal(await activity(item).getAttribute("aria-current"), "true");
    };
    const snap = async name => {
      await page.screenshot({ path: join(directory, name), animations: "disabled", timeout: 30_000 });
    };
    try {
      await step("entry-button-shortcut-and-chat-preservation", async () => {
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute("aria-pressed"), "false");
        const hadRoomSection = await roomSection.isVisible();
        const inactiveColor = await toggle.evaluate(button => getComputedStyle(button).color);
        await toggle.click();
        await activity(item).waitFor();
        assert.equal(await toggle.getAttribute("aria-pressed"), "true");
        assert.equal(await roomSection.isVisible(), false);
        assert.match(await toggle.getAttribute("aria-description") ?? "", /返回会话列表|Return to chat list/);
        assert.notEqual(await toggle.evaluate(button => getComputedStyle(button).color), inactiveColor);
        await select(item);
        const composer = surface(item).locator("textarea").first();
        await composer.fill("活动视图切换测试草稿");
        await toggle.click();
        await waitUntil(async () => await toggle.getAttribute("aria-pressed") === "false", "clicking the active icon returns to the chat list");
        assert.equal(await activity(item).isVisible(), false);
        if (hadRoomSection) assert.equal(await roomSection.isVisible(), true);
        assert.equal(await composer.inputValue(), "活动视图切换测试草稿");
        await toggle.click();
        await activity(item).waitFor();
        assert.equal(await toggle.getAttribute("aria-pressed"), "true");
        await page.keyboard.press("Control+Alt+u");
        await waitUntil(async () => await toggle.getAttribute("aria-pressed") === "false", "activity shortcut closed the view");
        await page.keyboard.press("Control+Alt+u");
        await waitUntil(async () => await toggle.getAttribute("aria-pressed") === "true", "activity shortcut reopened the view");
        assert.equal(await composer.inputValue(), "活动视图切换测试草稿");
        await waitUntil(async () => (await activity(item).textContent())?.includes("清单已经准备好"), "last assistant preview");
      });
      await step("five-streams-two-confirmations-and-one-question", async () => {
        for (const entry of allActive) {
          await select(entry);
          await surface(entry).locator("textarea").first().fill(entry.prompt);
          await send(entry).click();
          await waitUntil(() => fixture.requests.some(request => request.session === entry.id), entry.name + " provider request");
        }
        for (const entry of allActive) {
          const status = entry.action === "hold" ? /运行中|Running/ : entry.action === "approve" ? /待审批|Needs approval/ : /待回答|Needs an answer/;
          await checkState(entry, status);
          assert.equal(await activity(entry).count(), 1);
          evidence.state.push(await activity(entry).getAttribute("aria-label"));
        }
        assert.equal(fixture.holds.filter(hold => !hold.closed).length, 5);
        await select(item);
        await approve(item).waitFor();
        assert.equal(await readFile(item.approvalPath, "utf8").catch(() => null), null);
        await snap("activity-desktop.png");
      });
      await step("options-priorities-and-concurrent-completion", async () => {
        await options.click();
        const menu = page.getByRole("menu", { name: /活动视图选项|Activity view options/ });
        await menu.waitFor();
        assert.equal(await menu.getByRole("menuitemcheckbox").count(), 3);
        await snap("activity-options.png");
        await page.keyboard.press("Escape");
        assert.equal(await menu.isVisible(), false);
        assert.equal(fixture.holds.filter(hold => !hold.closed).length, 5);
        const completed = fixture.holds.slice(0, 3);
        completed.forEach(hold => hold.release());
        for (const finished of completed) {
          await checkState(fixture.sessions.find(entry => entry.id === finished.id), /有新消息|New messages/);
        }
        await options.click();
        await menu.getByRole("menuitem", { name: /全部标为已读|Mark all as read/ }).click();
        await waitUntil(async () => !/有新消息|New messages/.test(await activity(fixture.sessions[1]).getAttribute("aria-label") ?? ""), "clear activity unread marks");
        await checkState(item, /待审批|Needs approval/);
        await approve(item).click();
        await waitUntil(async () => (await readFile(item.approvalPath, "utf8").catch(() => "")) === "Approved activity fixture", "approved tool writes only after UI action");
      });
      await step("settings-type-scale-and-restored-activity", async () => {
        await page.getByRole("button", { name: /^(设置|Settings)$/ }).first().click();
        const general = page.locator('[data-settings-page="general"]');
        await general.waitFor();
        const measurement = await general.evaluate(element => {
          const font = selector => Number.parseFloat(getComputedStyle(element.querySelector(selector)).fontSize);
          return { title: font("h2"), section: font("h3"), label: font('[class*="rowTitle"]'), width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
        });
        assert.ok(measurement.title >= 24 && measurement.title <= 27, JSON.stringify(measurement));
        assert.ok(measurement.section >= 16 && measurement.section <= 18, JSON.stringify(measurement));
        assert.ok(measurement.label >= 13 && measurement.label <= 15, JSON.stringify(measurement));
        evidence.measurements.push(measurement);
        await snap("settings-general.png");
        await page.getByRole("button", { name: /返回 Piora|Back to Piora/ }).click();
        await reload();
        await waitUntil(async () => await toggle.getAttribute("aria-pressed") === "true", "activity mode restored on reload");
      });
    } finally {
      fixture.holds.forEach(hold => hold.release());
      await writeFile(join(directory, "activity-results.json"), JSON.stringify({ ...evidence, requests: fixture.requests }, null, 2));
    }
  },
};
