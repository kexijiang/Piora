import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const fixtures = new Map();
const appearanceCode = [
  "const color = 0x1234;",
  'const label = "workspace code search marker";',
  "",
  "export function getLabel() {",
  "  return label;",
  "}",
  `const longLine = "${"shared-width-".repeat(18)}";`,
].join("\n") + "\n";

export const workspaceAppearance = {
  id: "workspace-appearance",
  scope: "real Electron sidebar, search, file and review panels using a separate profile, on-disk conversations and a Git fixture",
  coverage: ["project picker and keyboard focus", "session context and project flyout", "rename and hover pin", "compact project menu", "group heading and create action", "search categories and file navigation", "unified diff width and code fonts"],
  limits: ["provider requests", "independent installer execution and in-place upgrade"],
  async prepare({ directory, paths, report }) {
    const source = join(directory, "preview-alpha");
    const destination = join(directory, "preview-beta");
    const sessionDirectory = join(paths.agent, "sessions", "--workspace-appearance--");
    await Promise.all([source, destination, sessionDirectory].map(path => mkdir(path, { recursive: true })));
    const git = (...args) => execFileSync("git", ["-C", source, ...args], { stdio: "pipe", windowsHide: true });
    git("init", "-b", "main");
    await writeFile(join(source, "README.md"), "Workspace appearance fixture\n");
    git("add", "README.md");
    git("-c", "user.name=Desktop Test", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Fixture baseline");
    await writeFile(join(source, "appearance.ts"), appearanceCode);
    const sessions = [[source, "Appearance alpha"], [destination, "Appearance beta"], [source, "Appearance move candidate"]];
    const ids = [];
    for (const [cwd, name] of sessions) {
      const id = randomUUID();
      const timestamp = new Date().toISOString();
      const entries = [
        { type: "session", version: 3, id, cwd, timestamp },
        { type: "message", id: "10000001", parentId: null, timestamp, message: { role: "user", content: `${name} · search-history-proof`, timestamp: Date.parse(timestamp) } },
        { type: "message", id: "10000002", parentId: "10000001", timestamp, message: { role: "assistant", content: [{ type: "text", text: "See [appearance.ts](./appearance.ts)." }], timestamp: Date.parse(timestamp), provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "stop" } },
        { type: "session_info", id: "10000003", parentId: "10000002", timestamp, name },
      ];
      await writeFile(join(sessionDirectory, `${timestamp.replaceAll(":", "-")}_${id}.jsonl`), entries.map(JSON.stringify).join("\n") + "\n");
      ids.push(id);
    }
    fixtures.set(directory, { source, destination, ids });
    report.fixture = { source, destination, ids, model: "not used" };
  },
  async run({ page, directory, step }) {
    const { destination, ids: [alpha, , movable] } = fixtures.get(directory);
    fixtures.delete(directory);
    const exact = (english, chinese) => new RegExp(`^(?:${english}|${chinese})$`);
    const row = id => page.locator(`[data-session-drag-id="${id}"]`);
    const capture = name => page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
    const taskMenu = page.getByRole("menu", { name: exact("Task menu", "任务菜单") });
    const search = page.getByRole("button", { name: exact("Search", "搜索") });
    const searchDialog = page.getByRole("dialog", { name: exact("Search", "搜索") });
    const searchInput = searchDialog.getByRole("textbox");
    const searchResults = searchDialog.locator("#unified-search-results");
    await page.setViewportSize({ width: 1440, height: 900 });

    await step("open-search-from-sidebar-heading", async () => {
      await row(alpha).waitFor();
      assert.equal(await search.evaluate(button => Boolean(button.closest('[class*="brandActions"]'))), true);
      await search.click();
      await searchDialog.waitFor();
      await searchResults.getByRole("button", { name: exact("New chat", "新对话") }).waitFor();
      await searchResults.getByRole("button", { name: exact("Open folder…", "打开文件夹…") }).waitFor();
      await searchResults.getByRole("button", { name: /Appearance alpha/ }).waitFor();
      await capture("search");
      await searchResults.getByRole("button", { name: exact("New chat", "新对话") }).click();
      await searchDialog.waitFor({ state: "hidden" });
    });

    await step("choose-project-in-launcher", async () => {
      const bar = page.locator("[data-new-session-project-bar]");
      await bar.getByText(exact("Local", "本机")).waitFor();
      await bar.getByRole("button", { name: exact("Choose project", "选择项目") }).click();
      await page.locator('[data-session-context="projects"]').getByRole("option", { name: "preview-alpha" }).click();
      await bar.getByRole("button", { name: /preview-alpha/ }).waitFor();
      await bar.getByRole("button", { name: exact("More project settings", "更多项目设置") }).waitFor();
      assert.equal(await page.locator('[data-composer-variant="launcher"] textarea').evaluate(input => input === document.activeElement), true);
      await capture("project-picker");
    });

    await step("hover-pin-and-rename-dialog", async () => {
      await row(alpha).hover();
      const pin = row(alpha).getByRole("button", { name: exact("Pin task", "置顶任务") });
      await pin.waitFor();
      assert.equal(await row(alpha).getByRole("button", { name: exact("Rename", "重命名") }).count(), 0);
      await pin.click();
      await row(alpha).hover();
      await row(alpha).getByRole("button", { name: exact("Unpin task", "取消置顶任务") }).click();
      await row(alpha).click({ button: "right" });
      await capture("session-menu");
      await taskMenu.getByRole("menuitem", { name: exact("Rename", "重命名") }).click();
      const dialog = page.getByRole("dialog", { name: exact("Rename chat", "重命名聊天") });
      const input = dialog.getByRole("textbox");
      assert.equal(await input.inputValue(), "Appearance alpha");
      assert.equal(await input.evaluate(element => element === document.activeElement), true);
      await input.fill("Discard this edit");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await row(alpha).getAttribute("aria-label"), "Appearance alpha");
      await row(alpha).press("Shift+F10");
      await taskMenu.getByRole("menuitem", { name: exact("Rename", "重命名") }).press("Enter");
      await capture("rename-dialog");
      await input.fill("Appearance renamed");
      await dialog.getByRole("button", { name: exact("Save", "保存") }).click();
      await page.waitForFunction(id => document.querySelector(`[data-session-drag-id="${id}"]`)?.getAttribute("aria-label") === "Appearance renamed", alpha);
    });

    await step("move-to-existing-project-in-side-menu", async () => {
      await row(movable).click({ button: "right" });
      const project = taskMenu.getByRole("menuitem", { name: exact("Project", "项目") });
      await project.hover();
      const targets = page.getByRole("menu", { name: exact("Choose a destination project", "选择目标项目") });
      const target = targets.getByRole("menuitem", { name: "preview-beta" });
      await target.waitFor();
      const [menuBox, targetsBox] = await Promise.all([taskMenu.boundingBox(), targets.boundingBox()]);
      assert.ok(targetsBox.x >= menuBox.x + menuBox.width, "wide viewport opens the project list alongside the task menu");
      await capture("project-submenu");
      await target.click();
      await page.waitForFunction(({ id, destination }) => document.querySelector(`[data-session-drag-id="${id}"]`)
        ?.closest("[data-project-drag-root]")?.getAttribute("data-project-drag-root").replaceAll("\\", "/").toLowerCase() === destination.replaceAll("\\", "/").toLowerCase(), { id: movable, destination });
    });

    await step("compact-project-and-group-controls", async () => {
      const projectMenuButton = page.getByRole("button", { name: exact("Project menu for preview-alpha", "preview-alpha 的项目菜单") });
      await projectMenuButton.locator("xpath=../..").hover();
      await projectMenuButton.click();
      const menu = page.getByRole("menu", { name: exact("Project menu for preview-alpha", "preview-alpha 的项目菜单") });
      await menu.waitFor();
      assert.equal(await menu.locator('[role^="menuitem"]').count(), 7);
      assert.doesNotMatch(await menu.innerText(), /preview-alpha|\bmain\b/);
      await capture("project-menu");
      await page.keyboard.press("Escape");
      const group = page.getByRole("region", { name: exact("Groups", "群聊") });
      const toggle = group.getByRole("button", { name: exact("Groups", "群聊") });
      if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
      const groupBox = await group.boundingBox();
      assert.ok(groupBox.height <= 34, "collapsed group area contains only its heading");
      await toggle.hover();
      await group.getByRole("button", { name: exact("New group", "新建群聊") }).click();
      const dialog = page.getByRole("dialog", { name: exact("New group", "新建群聊") });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    });

    await step("search-history-and-project-files", async () => {
      await row(alpha).click();
      await search.click();
      const categories = searchDialog.getByRole("group", { name: exact("Search categories", "搜索类别") });
      await categories.getByRole("button", { name: exact("Messages", "聊天记录") }).click();
      await searchInput.fill("search-history-proof");
      await searchResults.getByRole("button", { name: /Appearance renamed.*search-history-proof/ }).click();
      await searchDialog.waitFor({ state: "hidden" });
      await search.click();
      await categories.getByRole("button", { name: exact("File names", "文件名") }).click();
      await searchInput.fill("appearance.ts");
      await searchResults.getByRole("button", { name: "appearance.ts", exact: true }).waitFor();
      await categories.getByRole("button", { name: exact("Contents", "正文") }).click();
      await searchInput.fill("workspace code search marker");
      await searchResults.getByRole("button", { name: /appearance.ts.*workspace code search marker/ }).click();
      await page.locator(".piora-file-code-editor").waitFor();
      const style = await page.locator(".piora-file-code-editor .cm-content").evaluate(element => getComputedStyle(element).fontFamily);
      assert.match(style, /Consolas|Cascadia|JetBrains/);
      await capture("file-code");
    });

    await step("verify-unified-review-code", async () => {
      const gitToolsName = exact("Git tools", "Git 工具");
      await page.getByRole("button", { name: gitToolsName }).click();
      await page.getByRole("dialog", { name: gitToolsName })
        .getByRole("button", { name: exact("Open changes panel", "展开更改面板") }).click();
      const review = page.locator("#workspace-review");
      await review.getByRole("treeitem").filter({ hasText: "appearance.ts" }).click();
      await review.getByRole("button", { name: exact("Unified", "统一") }).click();
      const added = review.locator('[data-diff-file-status="added"] [data-diff-line]');
      await added.first().waitFor();
      const lines = await added.evaluateAll(elements => elements.map(element => ({
        width: element.getBoundingClientRect().width,
        background: getComputedStyle(element).backgroundColor,
        visibleNumbers: [...element.querySelectorAll('[class*="lineNumber"]')].filter(number => getComputedStyle(number).display !== "none").length,
      })));
      assert.ok(lines.length >= 7);
      assert.ok(lines.every(line => line.width === lines[0].width && line.background === lines[0].background && line.visibleNumbers === 1));
      await capture("review-code");
    });
  },
};
