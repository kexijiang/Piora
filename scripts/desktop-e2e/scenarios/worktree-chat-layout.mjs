import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareWorkflowModel } from "../workflow-model-fixture.mjs";

const longModelName = "Workspace Acceptance Model with an Extra Long Display Name for the Composer";

export const worktreeChatLayout = {
  id: "worktree-chat-layout",
  mode: "scripted-model",
  scope: "Windows Electron, real Git checkouts and session files, isolated profile and loopback model",
  coverage: ["docked and overlay file panels across projects and restart", "Markdown row edges", "shared new conversation screen with a preselected linked checkout", "long model name and Dream focus ring", "open Pocket with the keyboard shortcut and switch its header tabs"],
  limits: ["live provider", "release packaging"],
  async prepare(context) {
    const { paths, directory, report } = context;
    await prepareWorkflowModel(context, longModelName);
    const repo = join(directory, "project");
    const checkout = join(directory, "feature-worktree");
    const other = join(directory, "unrelated");
    const git = (...args) => execFileSync("git", args, { windowsHide: true, stdio: "pipe" });
    git("init", "-b", "main", repo);
    await writeFile(join(repo, "note.md"), "Stored file tab");
    git("-C", repo, "add", "note.md");
    git("-C", repo, "-c", "user.name=Desktop Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture");
    git("-C", repo, "worktree", "add", "-b", "feature", checkout);
    await mkdir(other);
    const folder = join(paths.agent, "sessions", "--workspace-layout--");
    await mkdir(folder, { recursive: true });
    const ids = [];
    for (const [cwd, name] of [[repo, "Main fixture"], [checkout, "Linked checkout"], [other, "Other project"]]) {
      const id = randomUUID(), timestamp = new Date().toISOString();
      const text = "[note.md](./note.md)\n\n| 端 | 入口 |\n| --- | --- |\n| PC | A |\n| 手机 | B |";
      const message = { role: "assistant", content: [{ type: "text", text }], timestamp: Date.now(), provider: "desktop-workflow-fixture", model: "plan-goal", api: "openai-completions", stopReason: "stop" };
      const entries = [{ type: "session", version: 3, id, cwd, timestamp },
        { type: "message", id: "a1000001", parentId: null, timestamp, message: { role: "user", content: name, timestamp: Date.now() } },
        { type: "message", id: "a1000002", parentId: "a1000001", timestamp, message },
        { type: "session_info", id: "a1000003", parentId: "a1000002", timestamp, name }];
      await writeFile(join(folder, id + ".jsonl"), entries.map(row => JSON.stringify(row)).join("\n") + "\n");
      ids.push(id);
    }
    Object.assign(report.fixture, { repo, checkout, ids });
    fixtures.set(directory, { repo, checkout, ids });
  },
  async run({ page, directory, step, restart, waitUntil, getBrowser }) {
    const { repo, checkout, ids: [main, linked, other] } = fixtures.get(directory);
    fixtures.delete(directory);
    const wideWindow = { width: 1440, height: 900 };
    const row = id => page.locator('[data-session-drag-id="' + id + '"]');
    const project = () => row(main).locator("xpath=ancestor::section[@data-project-drag-root][1]");
    const openSidebar = async () => {
      const button = page.locator(".desktop-titlebar-sidebar-toggle");
      if (await button.getAttribute("aria-expanded") === "false") await button.click();
    };
    const open = async id => { await openSidebar(); await row(id).click(); };
    const toggle = () => page.locator(".right-panel-toggle");
    const closed = () => page.locator('.right-panel-toggle[aria-expanded="false"]').waitFor();
    await step("prepare-history-routes", async () => {
      await page.setViewportSize(wideWindow);
      // Compile cold development routes before measuring the actual UI flow.
      const statuses = await page.evaluate(async id => Promise.all([
        "/api/sessions/" + id + "?deferThinking=1&deferMedia=1&view=transcript", "/api/sessions/" + id + "/state?view=chat",
      ].map(async url => {
        const response = await fetch(url, { cache: "no-store" });
        await response.text();
        return response.status;
      })), linked);
      assert.deepEqual(statuses, [200, 200]);
    });
    await step("project-and-table", async () => {
      await open(linked);
      await project().locator('[data-session-drag-id="' + linked + '"]').waitFor();
      const table = page.locator(".markdown-table-wrap");
      await table.waitFor();
      const edges = await table.evaluate(wrap => {
        const rect = wrap.getBoundingClientRect(), css = getComputedStyle(wrap);
        return { left: rect.left + parseFloat(css.borderLeftWidth), right: rect.right - parseFloat(css.borderRightWidth),
          background: css.backgroundColor, rows: Array.from(wrap.querySelectorAll("tr"), row => [row.cells[0].getBoundingClientRect().left, row.cells[row.cells.length - 1].getBoundingClientRect().right]) };
      });
      assert.equal(edges.rows.length, 3);
      assert.notEqual(edges.background, "rgba(0, 0, 0, 0)");
      for (const [start, end] of edges.rows) assert.ok(Math.abs(edges.left - start) <= 1 && Math.abs(edges.right - end) <= 1, JSON.stringify(edges));
      await page.screenshot({ path: join(directory, "table-edges.png") });
    });
    await step("closed-panel-and-restored-files", async () => {
      await page.getByRole("link", { name: "note.md" }).click();
      await page.locator('.right-panel-toggle[aria-expanded="true"]').waitFor();
      await toggle().click();
      await closed();
      await page.setViewportSize({ width: 1024, height: 720 });
      await page.getByRole("link", { name: "note.md" }).click();
      const backdrop = page.locator(".right-panel-overlay-backdrop.is-open");
      await backdrop.click({ position: { x: 64, y: 240 } });
      await closed();
      await page.setViewportSize(wideWindow);
      await open(other);
      await page.locator('[data-chat-surface][data-session-id="' + other + '"] table').waitFor();
      await closed();
      await open(linked);
      await page.getByRole("link", { name: "note.md" }).waitFor();
      await closed();
    });
    let createdId;
    await step("create-send-and-reload-linked-session", async () => {
      await openSidebar();
      const launcher = page.getByRole("main", { name: /^(Start a new task|开始新任务)$/ });
      await page.getByRole("button", { name: /^(New chat|新对话)$/ }).first().click();
      await launcher.getByRole("button", { name: /^(Choose project|选择项目)$/ }).waitFor();
      const heading = await launcher.getByRole("heading", { level: 1 }).innerText();
      await open(linked);
      const add = project().getByRole("button", { name: new RegExp("feature-worktree.*(新建会话|$)") });
      await add.click();
      const projectChoice = launcher.getByRole("button", { name: /^(Change project|更改项目)/ });
      await projectChoice.waitFor();
      assert.equal(await projectChoice.getAttribute("title"), repo);
      assert.equal(await launcher.getByRole("heading", { level: 1 }).innerText(), heading);
      await launcher.getByRole("button", { name: /^(More project settings|更多项目设置)$/ }).waitFor();
      assert.equal(new URL(page.url()).searchParams.has("session"), false);
      const composer = launcher.locator(".chat-composer-textarea");
      await composer.fill("Linked worktree first message");
      // The new checkout resolves its own model list after the draft is already editable.
      const send = page.getByRole("button", { name: /^(Send|发送)$/ }).and(page.locator(":enabled"));
      await send.waitFor();
      assert.equal(await composer.inputValue(), "Linked worktree first message");
      await composer.press("Enter");
      await page.getByText("Plan / Goal fixture", { exact: true }).waitFor({ timeout: 120_000 });
      createdId = new URL(page.url()).searchParams.get("session");
      assert.ok(createdId && ![main, linked, other].includes(createdId));
      const item = project().locator('[data-session-drag-id="' + createdId + '"]');
      await item.waitFor();
      await page.reload();
      await item.waitFor();
      await item.click();
      const transcript = page.locator('[data-chat-surface][data-session-id="' + createdId + '"]');
      await transcript.getByText("Linked worktree first message", { exact: true }).waitFor();
      const info = await page.evaluate(async id => (await (await fetch("/api/sessions?view=metadata&sessionId=" + id)).json()).sessions[0], createdId);
      assert.equal(info.cwd, checkout);
      assert.equal(info.projectRoot, repo);
      assert.equal(info.worktreeBranch, "feature");
    });
    await step("long-model-and-dream-composer-focus", async () => {
      await page.getByRole("button", { name: /^(Settings|设置)$/ }).click();
      const dialog = page.getByRole("dialog", { name: /^(Settings|设置)$/ });
      await dialog.getByRole("button", { name: /^(Appearance & Language|外观与界面)$/ }).click();
      await dialog.locator('[data-settings-id="appearance.theme"] button[aria-expanded]').click();
      await dialog.locator('[role="radio"][data-theme-id="dream"]').click();
      await page.locator('html[data-theme="dream"]').waitFor();
      await dialog.getByRole("button", { name: /^(Back to Piora|返回 Piora)$/ }).click();
      await page.setViewportSize({ width: 1024, height: 720 });
      const model = page.locator(".chat-composer-footer .model-settings-control .model-settings-trigger");
      await model.waitFor();
      assert.equal(await model.getAttribute("title"), longModelName);
      const geometry = await model.locator(".model-settings-trigger-label").evaluate(label => {
        const footer = label.closest(".chat-composer-footer");
        return { clipped: label.clientWidth > 0 && label.scrollWidth > label.clientWidth,
          overflow: getComputedStyle(label).textOverflow, footerFits: footer.scrollWidth <= footer.clientWidth + 1 };
      });
      assert.deepEqual(geometry, { clipped: true, overflow: "ellipsis", footerFits: true });
      const composer = page.locator(".chat-composer-textarea");
      await composer.focus();
      assert.deepEqual(await composer.evaluate(field => {
        const css = getComputedStyle(field);
        return [css.borderTopWidth, css.boxShadow, css.outlineStyle, field.closest(".chat-composer-surface").matches(":focus-within")];
      }), ["0px", "none", "none", true]);
      await page.screenshot({ path: join(directory, "compact-dream-composer.png") });
      await page.setViewportSize(wideWindow);
    });
    await step("open-pocket-with-shortcut", async () => {
      // The previous step leaves focus in the composer, where application shortcuts are preserved.
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
      await page.keyboard.press("Control+Space");
      const panel = await waitUntil(() => getBrowser().contexts().flatMap(context => context.pages()).find(p => p.url().includes("/desktop-companion-panel")), "Pocket window");
      const tabs = panel.locator('header [role="tablist"][aria-orientation="horizontal"]');
      await tabs.waitFor({ timeout: 120_000 });
      const active = tabs.locator('[aria-selected="true"]');
      await active.focus();
      await active.press("End");
      await tabs.locator('#cabin-tab-mind[aria-selected="true"]').waitFor();
      await active.press("Home");
      await active.press("ArrowRight");
      await tabs.locator('#cabin-tab-quick-access[aria-selected="true"]').waitFor();
      await tabs.locator("#cabin-tab-tasks").click();
      await panel.locator('[role="tabpanel"][data-tool="tasks"]').waitFor();
      const geometry = await tabs.evaluate(nav => {
        const bar = nav.closest("header").getBoundingClientRect(), rect = nav.getBoundingClientRect();
        return { top: rect.top, rightGap: bar.right - rect.right, bottom: rect.bottom, headerBottom: bar.bottom };
      });
      assert.ok(geometry.top >= 0 && geometry.rightGap <= 20 && geometry.bottom <= geometry.headerBottom);
      await panel.screenshot({ path: join(directory, "pocket-header.png") });
      await panel.setViewportSize({ width: 380, height: 720 });
      await active.press("End");
      const lastTab = tabs.locator('#cabin-tab-mind[aria-selected="true"]');
      await lastTab.waitFor();
      await panel.waitForFunction(() => {
        const nav = document.querySelector('header [role="tablist"]');
        const box = nav.getBoundingClientRect(), last = nav.querySelector('[aria-selected="true"]').getBoundingClientRect();
        return last.left >= box.left && last.right <= box.right + 1 && box.right <= innerWidth;
      });
      await panel.screenshot({ path: join(directory, "pocket-header-narrow.png") });
    });
    await step("restore-closed-panel-after-normal-quit", async () => {
      await page.waitForFunction(() => localStorage.getItem("piora-right-panel-open") === "false");
      page = await restart({ graceful: true });
      await page.setViewportSize(wideWindow);
      await open(linked);
      await page.getByRole("link", { name: "note.md" }).waitFor();
      await closed();
      await toggle().click();
      await page.locator('.right-panel-toggle[aria-expanded="true"]').waitFor();
      await toggle().click();
      await closed();
    });
  },
};

const fixtures = new Map();
