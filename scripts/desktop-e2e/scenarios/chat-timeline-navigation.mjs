import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// One branch fits the initial chat projection. The other deliberately
// exceeds it so the jump must perform an anchored disk read.
const fixtures = [
  { sessionId: randomUUID(), turnCount: 320, paged: true },
  { sessionId: randomUUID(), turnCount: 120, paged: false },
];
const entryId = index => index.toString(16).padStart(8, "0");

async function seed(folder, workspace, { sessionId, turnCount }) {
  const timestamp = new Date().toISOString();
  const entries = [{ type: "session", version: 3, id: sessionId, cwd: workspace, timestamp }];
  for (let index = 1; index <= turnCount * 2; index++) {
    const turn = Math.ceil(index / 2);
    const message = index % 2 === 1
      ? { role: "user", content: "Timeline fixture question " + turn }
      : { role: "assistant", content: [{ type: "text", text: "Timeline fixture reply " + turn }],
        provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "stop" };
    entries.push({ type: "message", id: entryId(index), parentId: index === 1 ? null : entryId(index - 1),
      timestamp, message: { ...message, timestamp: Date.parse(timestamp) + index } });
  }
  entries.push({ type: "session_info", id: entryId(turnCount * 2 + 1), parentId: entryId(turnCount * 2),
    timestamp, name: "Timeline navigation · " + turnCount });
  await writeFile(join(folder, sessionId + ".jsonl"), entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
}

export const chatTimelineNavigation = {
  id: "chat-timeline-navigation",
  scope: "Windows Electron and the local history API with synthetic on-disk turns",
  coverage: ["jump to the first question outside the latest page", "read the first reply and following turns", "return to the latest reply",
    "navigate already loaded history without another page request", "keep a focused marker's tooltip current when the timeline fills in"],
  limits: ["live model requests", "installed packages", "non-Windows platforms"],
  async prepare({ paths, directory, report }) {
    const workspace = join(directory, "timeline-workspace");
    const folder = join(paths.agent, "sessions", "--timeline-fixture--");
    await Promise.all([mkdir(workspace, { recursive: true }), mkdir(folder, { recursive: true })]);
    for (const fixture of fixtures) await seed(folder, workspace, fixture);
    report.fixture = { branches: fixtures };
  },
  async run(context) {
    for (const fixture of fixtures) {
      const requests = [];
      const track = request => {
        const url = new URL(request.url());
        if (url.pathname === "/api/sessions/" + fixture.sessionId) requests.push(url);
      };
      context.page.on("request", track);
      try { await navigate(context, fixture, requests); }
      finally { context.page.off("request", track); }
    }
  },
};

async function navigate({ page, step, waitUntil, screenshot }, { sessionId, turnCount, paged }, requests) {
  const prefix = paged ? "" : "loaded-";
  const viewport = page.locator('[data-chat-surface][data-session-id="' + sessionId + '"] .chat-scroll-container');
  const timeline = page.getByTestId("chat-timeline");
  const inViewport = index => viewport.evaluate((element, id) => {
    const row = element.querySelector('[data-chat-entry-id="' + id + '"]');
    if (!row) return false;
    const bounds = element.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return rect.top < bounds.bottom && rect.bottom > bounds.top;
  }, entryId(index));
  const latest = () => inViewport(turnCount * 2);

  await step(prefix + "open-latest-page", async () => {
    await page.locator('[data-session-drag-id="' + sessionId + '"]').click();
    await waitUntil(latest, "the latest reply to be in the viewport");
    assert.equal(await viewport.locator('[data-chat-entry-id="00000001"]').count(), 0);
  });
  await step(prefix + "jump-to-first-timeline-question", async () => {
    await timeline.locator('[data-minimap-node-index="0"]').hover();
    const first = timeline.getByRole("button", {
      name: /^(跳转到第 1 条用户消息：|Jump to prompt 1: )Timeline fixture question 1$/,
    });
    await first.waitFor();
    // The hovered marker initially represented the beginning of the tail.
    // After loading the full timeline its accessible label and tooltip
    // must both describe the first prompt, even without moving the mouse.
    await first.focus();
    const tooltip = page.locator("#pi-app-tooltip");
    await waitUntil(async () => Boolean(await tooltip.textContent()), "timeline tooltip after focusing a marker");
    assert.equal(await tooltip.textContent(), "Timeline fixture question 1");
    if (paged) {
      const [response] = await Promise.all([
        page.waitForResponse(candidate => {
          const url = new URL(candidate.url());
          return url.pathname === "/api/sessions/" + sessionId && url.searchParams.get("around") === entryId(1);
        }),
        first.click(),
      ]);
      assert.equal(response.status(), 200);
      const { historyPage, context } = await response.json();
      assert.ok(historyPage.newer, "the head page still has later messages");
      const firstMessage = context.messages[0];
      assert.equal(firstMessage.role, "user");
      const text = typeof firstMessage.content === "string" ? firstMessage.content : firstMessage.content.map(part => part.text).join("");
      assert.equal(text, "Timeline fixture question 1");
    } else await first.click();
    await waitUntil(() => inViewport(1), "the first question to be in the viewport");
    await waitUntil(() => inViewport(2), "the first reply to follow the first question");
    await waitUntil(() => inViewport(3), "the second question to follow the first reply");
    await screenshot(prefix + "first-question-and-following-turns.png");
  });
  await step(prefix + "return-to-latest-message", async () => {
    await page.getByRole("button", {
      name: /^(滚动到最新消息|滚动到最新内容并恢复自动跟随|Scroll to latest message|Scroll to latest and resume automatic follow)$/,
    }).click();
    await waitUntil(latest, "the latest reply to be back in the viewport");
    await waitUntil(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop <= 2),
      "the conversation to be scrolled to the end");
    assert.equal(requests.filter(url => url.searchParams.get("around") === entryId(1)).length, paged ? 1 : 0);
    if (!paged) assert.equal(requests.filter(url => ["around","older","newer"].some(k => url.searchParams.has(k))).length, 0);
    await screenshot(prefix + "returned-to-latest-reply.png");
  });
}
