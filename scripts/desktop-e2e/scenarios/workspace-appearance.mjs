import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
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
  coverage: ["project picker and keyboard focus", "session context and project flyout", "rename and hover pin", "compact project menu", "group heading and create action", "search categories and file navigation", "chat and editor syntax colors and independent font sizes in light and dark themes", "current-run and file code parity", "unified diff width and code fonts"],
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
    const assistantText = "See [appearance.ts](./appearance.ts).\n\n```ts\n" + appearanceCode + "```";
    const ids = [];
    for (const [cwd, name] of sessions) {
      const id = randomUUID();
      const timestamp = new Date().toISOString();
      const entries = [
        { type: "session", version: 3, id, cwd, timestamp },
        { type: "message", id: "10000001", parentId: null, timestamp, message: { role: "user", content: `${name} · search-history-proof`, timestamp: Date.parse(timestamp) } },
        { type: "message", id: "10000002", parentId: "10000001", timestamp, message: { role: "assistant", content: [{ type: "text", text: assistantText }], timestamp: Date.parse(timestamp), provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "stop" } },
        { type: "session_info", id: "10000003", parentId: "10000002", timestamp, name },
      ];
      await writeFile(join(sessionDirectory, `${timestamp.replaceAll(":", "-")}_${id}.jsonl`), entries.map(JSON.stringify).join("\n") + "\n");
      ids.push(id);
    }
    const runDirectory = join(paths.agent, "piora", "prompt-file-changes");
    await mkdir(runDirectory, { recursive: true });
    const sessionId = ids[0];
    const fileLines = appearanceCode.trimEnd().split("\n");
    const patch = [
      "--- a/appearance.ts", "+++ b/appearance.ts",
      `@@ -1,${fileLines.length} +1,${fileLines.length} @@`,
      "-const color = 0x0001;", `+${fileLines[0]}`,
      ...fileLines.slice(1).map(line => ` ${line}`),
    ].join("\n") + "\n";
    const runKey = createHash("sha256").update(sessionId).digest("hex");
    const finishedAt = Date.now();
    await writeFile(join(runDirectory, `${runKey}.json`), JSON.stringify({
      sessionId, runId: randomUUID(), cwd: source, startedAt: finishedAt - 100,
      finishedAt, status: "complete", partial: true, uncheckedCount: 1,
      files: [{
        path: join(source, "appearance.ts"), kind: "modified", additions: 1, deletions: 1,
        patchRevision: createHash("sha256").update(patch).digest("hex"), patch,
      }],
    }));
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
      const projectPicker = bar.getByRole("button", { name: exact("Choose project", "选择项目") });
      await projectPicker.waitFor();
      assert.equal(await bar.locator(":scope > *").count(), 1, "the project picker is the only element in the empty project bar");
      assert.equal(await projectPicker.locator("svg").count(), 1, "the project picker shows only the folder icon");
      await projectPicker.click();
      await page.locator('[data-session-context="projects"]').getByRole("option", { name: "preview-alpha" }).click();
      const selectedProject = bar.getByRole("button", { name: /preview-alpha/ });
      await selectedProject.waitFor();
      await bar.getByRole("button", { name: exact("More project settings", "更多项目设置") }).waitFor();
      assert.equal(await bar.locator(":scope > *").count(), 2, "only the selected project and settings remain in the bar");
      assert.equal(await selectedProject.locator("svg").count(), 1, "the selected project shows only the folder icon");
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
      await taskMenu.getByRole("menuitem", { name: exact("Show in folder", "显示文件位置") }).waitFor();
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

    await step("verify-chat-and-editor-code-appearance", async () => {
      const chatBody = page.locator("[data-chat-surface] .markdown-assistant-message").filter({ has: page.locator(".markdown-code-block") });
      const chat = chatBody.locator(".markdown-code-block");
      const chatCode = chat.locator("pre > code");
      const editor = page.locator("#file-panel .cm-content");
      const settings = page.getByRole("dialog", { name: exact("Settings", "设置") });
      const selectAppearance = async (theme, uiSize, codeSize) => {
        await page.getByRole("button", { name: exact("Settings", "设置") }).click();
        await settings.getByRole("button", { name: exact("Appearance & Language", "外观与界面") }).click();
        await settings.getByRole("tab", { name: exact("Theme & colors", "主题与配色") }).click();
        await settings.locator(`[role="radio"][data-theme-id="${theme}"]`).click();
        await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
        await settings.getByRole("tab", { name: exact("Fonts", "字体") }).click();
        await settings.locator(`[data-ui-font-size-choice="${uiSize}"]`).click();
        await settings.locator(`[data-code-font-size-choice="${codeSize}"]`).click();
        await page.locator(`html[data-ui-font-size="${uiSize}"][data-code-font-size="${codeSize}"]`).waitFor({ state: "attached" });
        await settings.getByRole("button", { name: exact("Back to Piora", "返回 Piora") }).click();
        await settings.waitFor({ state: "hidden" });
      };
      const tokens = ["const", "0x1234", '"workspace code search marker"', "getLabel"];
      const colors = container => Promise.all(tokens.map(token =>
        container.getByText(token, { exact: true }).first().evaluate(element => getComputedStyle(element).color),
      ));
      const typography = element => element.evaluate(node => {
        const { fontFamily, fontSize, fontWeight, fontVariantLigatures, lineHeight } = getComputedStyle(node);
        return { fontFamily, fontSize, fontWeight, fontVariantLigatures, lineHeight };
      });
      for (const [theme, uiSize, codeSize] of [["light", 14, 15], ["dark", 20, 24]]) {
        await selectAppearance(theme, uiSize, codeSize);
        await chat.getByRole("button", { name: exact("Copy", "复制") }).waitFor();
        const editorColors = await colors(editor);
        assert.equal(new Set(editorColors).size, tokens.length, "editor distinguishes all tested syntax roles");
        assert.deepEqual(await colors(chatCode), editorColors);
        const prose = await typography(chatBody.locator("p").first());
        const { fontSize: chatSize, lineHeight: chatLineHeight, ...chatCodeStyle } = await typography(chatCode);
        const { fontSize: editorSize, lineHeight: editorLineHeight, ...editorCodeStyle } = await typography(editor);
        assert.equal(prose.fontSize, `${uiSize}px`);
        assert.equal(chatSize, prose.fontSize, "fenced code uses the same size as chat prose");
        assert.equal(chatLineHeight, prose.lineHeight);
        assert.equal(editorSize, `${codeSize}px`, "the editor follows its own size setting");
        assert.ok(Math.abs(parseFloat(editorLineHeight) - codeSize * 1.65) < 0.1);
        assert.deepEqual(chatCodeStyle, editorCodeStyle, "chat and editor still share the monospace typography");
        assert.ok(await chat.locator("pre").evaluate(element => element.scrollWidth > element.clientWidth));
        await capture(`chat-and-editor-${theme}`);
      }
      await selectAppearance("light", 14, 15);
    });

    await step("match-run-change-and-file-code", async () => {
      const filePanel = page.locator("#file-panel");
      const editorKeyword = filePanel.locator(".cm-line").filter({ hasText: "0x1234" }).getByText("const", { exact: true });
      const editorColor = await editorKeyword.evaluate(token => getComputedStyle(token).color);
      await filePanel.getByRole("button", { name: exact("Source", "源代码") }).click();
      const source = filePanel.locator('.file-source-line[data-line-number="1"] .file-source-line-content');
      const readAppearance = async line => {
        const keyword = line.getByText("const", { exact: true });
        await keyword.waitFor();
        const typography = await line.evaluate(element => {
          const { fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(element);
          return { fontFamily, fontSize, fontWeight, lineHeight };
        });
        return { ...typography, keyword: await keyword.evaluate(token => getComputedStyle(token).color) };
      };
      const sourceAppearance = await readAppearance(source);
      assert.equal(sourceAppearance.keyword, editorColor, "file source and editor use the same keyword color");
      await capture("file-source");

      const summary = page.locator("[data-run-changes-summary]");
      await summary.getByRole("button", { name: /^(?:Changed 1 file this run · 1 unchecked|本轮已更改 1 个文件 · 1 个未检查)$/ }).click();
      const runChanges = filePanel.locator("[data-run-file-diff]");
      await runChanges.getByRole("button", { name: exact("Unified", "合并视图") }).click();
      const changedLine = runChanges.locator("[data-diff-line]").filter({ hasText: "0x1234" });
      assert.deepEqual(await readAppearance(changedLine.locator("code")), sourceAppearance);
      assert.equal(await changedLine.locator('[class*="lineNumber"]:visible').count(), 1);
      assert.equal(await runChanges.getByText("0x0001", { exact: true }).isVisible(), true);
      await capture("run-changes-code");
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
