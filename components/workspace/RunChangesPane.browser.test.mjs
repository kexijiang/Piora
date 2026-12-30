import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const root = path.resolve(import.meta.dirname, "../..");
const workspace = "C:/fixture";
const gitStatus = {
  isGitRepository: true, repositoryRoot: workspace, branch: "main", additions: 8, deletions: 3,
  files: [
    { filePath: `${workspace}/changed.txt`, status: "modified", code: "M", indexStatus: " ", worktreeStatus: "M", additions: 2, deletions: 1 },
    { filePath: `${workspace}/gone.txt`, status: "deleted", code: "D", indexStatus: " ", worktreeStatus: "D", additions: 0, deletions: 1 },
    { filePath: "C:\\fixture\\entry\\src\\main\\ets\\workspace-notes.md", status: "modified", code: "M", indexStatus: " ", worktreeStatus: "M", additions: 6, deletions: 1 },
  ],
};

test("run file changes settle after Stop, keep their scope distinct from Git, and reset per run", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-run-changes-"));
  let browser;
  const pendingDiffResponse = Promise.withResolvers();
  try {
    await writeFile(path.join(directory, "ts.cjs"), `
      const ts = require(${JSON.stringify(require.resolve("typescript"))});
      module.exports = source => ts.transpileModule(source, {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
      }).outputText;
    `);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=function(source){
      const prefix=require("node:path").basename(this.resourcePath).replace(/\\W/g,"_");
      const names=Object.fromEntries([...source.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+"_"+m[1]]));
      const css=source.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,name)=>"."+names[name]);
      return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names);
    };`);
    const stubs = path.join(directory, "stubs.tsx");
    await writeFile(stubs, `
      export const FileExplorer=()=>null, FileViewer=()=>null, TabBar=()=>null, ReviewPanel=()=>null,
        CommandPanel=()=>null, BrowserPanel=()=>null, SafeHarmonyPanel=()=>null, AutomationPanel=()=>null,
        SSHPanel=()=>null, DesignToHarmonyPanel=()=>null, PlanSidePanelTab=()=>null, GoalSidePanelTab=()=>null,
        SideChatMenuEntries=()=>null, SideChatTabPanels=()=>null, SideChatTabStripItems=()=>null;
      export default ()=>()=>null;
    `);
    await writeFile(path.join(directory, "entry.tsx"), `
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { I18nProvider } from "@/hooks/useI18n";
      import { GitToolsPopover } from "@/components/workspace/GitToolsPopover";
      import { ReviewPanel } from "@/components/workspace/ReviewPanel";
      import { RightPanel } from "@/components/workspace/RightPanel";
      import { RunChangesSummary } from "@/components/workspace/RunChangesSummary";
      import { useRunFileChanges } from "@/components/workspace/useRunFileChanges";
      const noop = () => {};
      const gitStatus = ${JSON.stringify(gitStatus)};
      function Fixture() {
        const [running, setRunning] = useState(true);
        const [mode, setMode] = useState("run");
        const [filePaneLayout, setFilePaneLayout] = useState("split");
        const [active, setActive] = useState(true);
        const [tab, setTab] = useState("files");
        const [sessionId, setSessionId] = useState("fixture");
        const [reviewOpen, setReviewOpen] = useState(false);
        const { snapshot, reportStart } = useRunFileChanges(sessionId, true, running, 0);
        const expanded = !reviewOpen && active && tab === "files" && mode === "run";
        return <I18nProvider>
          <button type="button" onClick={() => setRunning(false)}>Stop fixture</button>
          <button type="button" onClick={() => { reportStart(sessionId, "run-next", 2); setRunning(true); }}>Next run</button>
          <button type="button" onClick={() => { reportStart(sessionId, "run-empty", 3); setRunning(false); }}>Empty run</button>
          <button type="button" onClick={() => setSessionId("other")}>Other chat</button>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <GitToolsPopover cwd={gitStatus.repositoryRoot} status={gitStatus} onOpenChanges={() => setReviewOpen(true)}
              onOpenCommit={noop} onSelectWorktree={noop} />
          </div>
          <div id="change-scope-evidence">
            {snapshot && <RunChangesSummary key={snapshot.sessionId + ":" + snapshot.runId} snapshot={snapshot}
              expanded={expanded} onToggle={() => { setReviewOpen(false); setActive(!expanded); setMode("run"); setTab("files"); }} />}
            {reviewOpen && <div id="workspace-review-fixture" style={{ height: 420, display: "flex", flexDirection: "column" }}>
              <ReviewPanel cwd={gitStatus.repositoryRoot} refreshKey={0} onRefresh={noop} onOpenFile={noop} />
            </div>}
          </div>
          <div id="file-panel" style={{ height: 540, display: active && !reviewOpen ? "flex" : "none", flexDirection: "column" }}>
            <RightPanel activeTab={tab} onActiveTabChange={setTab} openTools={['files']} onOpenToolsChange={noop} onCloseWorkflowTab={noop} active={active} maximized={false} onMaximizedChange={noop}
              onClosePanel={() => setActive(false)} cwd={null} refreshKey={0} fileNavMode={mode}
              filePaneLayout={filePaneLayout} onFilePaneLayoutChange={setFilePaneLayout}
              onFileNavModeChange={setMode} runFileChanges={snapshot} fileTabs={[]} activeFileTabId={null}
              canReopenClosedFileTab={false} onSelectFileTab={noop} onCloseFileTab={noop} onCloseOtherFileTabs={noop}
              onCloseFileTabsToRight={noop} onMoveFileTab={noop} onReopenClosedFileTab={noop}
              onOpenFile={() => setMode("tree")} onDirtyChange={noop} onRefresh={noop} onMention={noop}
              onMentions={noop} onMentionLines={noop} selectedAutomationId={null} sessionId={sessionId} capabilities={null} />
          </div>
        </I18nProvider>;
      }
      createRoot(document.getElementById("root")).render(<Fixture />);
    `);
    const compiler = webpack({
      mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: ["node_modules", path.join(root, "node_modules")], alias: {
        "@": root,
        ...Object.fromEntries(["../FileExplorer", "../FileViewer", "../TabBar", "./ReviewPanel", "./CommandPanel",
          "./BrowserPanel", "./HarmonyPanel", "../AutomationPanel", "./SSHPanel", "./design-to-harmony/DesignToHarmonyPanel",
          "../workflow/PlanSidePanelTab", "../workflow/GoalSidePanelTab", "../side-chat/SideChatRightPanelSlots",
          "next/dynamic"].map(name => [name + "$", stubs])),
      } },
      module: { rules: [
        { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "ts.cjs") },
        { test: /\.css$/, use: path.join(directory, "css.cjs") },
      ] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
      if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
      else resolve();
    })));
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 740 } });
    await page.addInitScript(() => {
      if (!localStorage.getItem("pi-locale")) localStorage.setItem("pi-locale", "zh-CN");
    });
    const capture = process.env.PIORA_GIT_CHANGE_SCOPE_SCREENSHOTS;
    if (capture) await mkdir(capture, { recursive: true });
    const css = await readFile(path.join(root, "node_modules/tailwindcss/preflight.css"), "utf8")
      + (await readFile(path.join(root, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    let requests = 0;
    const identity = { sessionId: "fixture", runId: "run", cwd: "C:/fixture", startedAt: 1, partial: false };
    const changedFile = { path: "C:/fixture/changed.txt", kind: "modified", additions: 2, deletions: 1, patchRevision: "edited" };
    const deletedFile = { path: "C:/fixture/gone.txt", kind: "deleted", additions: 0, deletions: 1, patchRevision: "deleted" };
    const pendingFile = { path: "C:/fixture/later.txt", kind: "modified", diffOnDemand: true };
    const binaryFile = { path: "C:/fixture/image.bin", kind: "added", unavailableReason: "binary" };
    let snapshot = { ...identity, status: "running", files: [] };
    let pendingLine = "reconstructed line";
    const requestedDiffs = [];
    const generationRequests = [];
    const releaseGeneration = Promise.withResolvers();
    await page.route("http://run-changes.test/**", async route => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname === "/api/git/commit-message") {
        generationRequests.push(route.request().postDataJSON());
        if (generationRequests.length === 1) return route.fulfill({ status: 422, json: { code: "model_unavailable" } });
        if (generationRequests.length === 2) await releaseGeneration.promise;
        return route.fulfill({ json: { message: "更新变更记录并保留原有内容" } });
      }
      if (pathname === "/api/agent/fixture/changes") {
        if (searchParams.has("path")) {
          const file = searchParams.get("path");
          requestedDiffs.push([searchParams.get("runId"), file]);
          if (file === binaryFile.path) return route.fulfill({ json: { patch: null, unavailableReason: "binary" } });
          if (file === pendingFile.path) await pendingDiffResponse.promise;
          const patch = file === deletedFile.path
            ? "--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-deleted from this run\n"
            : file === pendingFile.path
              ? `--- a/later.txt\n+++ b/later.txt\n@@ -1 +1 @@\n-old line\n+${pendingLine}\n`
              : "--- a/changed.txt\n+++ b/changed.txt\n@@ -1 +1,2 @@\n-old line\n+new line\n+second line\n";
          return route.fulfill({ json: { patch } });
        }
        requests += 1;
        return route.fulfill({ json: snapshot });
      }
      if (pathname === "/api/agent/other/changes") return route.fulfill({ json: null });
      if (pathname === "/api/worktrees") return route.fulfill({ json: {
        projectRoot: workspace, isGit: true, isTopLevel: true, worktrees: [{ path: workspace, branch: "main", isMain: true }],
      } });
      const child = workspace + "/child";
      if (pathname === "/api/cwd/browse") return route.fulfill({ json: {
        path: searchParams.get("path"), directories: [{ name: "child", path: child }, { name: "src", path: workspace + "/src" }],
      } });
      if (searchParams.get("cwd") === child) {
        if (pathname === "/api/git/status") return route.fulfill({ json: {
          ...gitStatus, repositoryRoot: child, branch: "nested", files: [{ ...gitStatus.files[0], filePath: child + "/inner.txt", indexStatus: "M", worktreeStatus: " " }],
        } });
        if (pathname === "/api/git/branches") return route.fulfill({ json: { currentBranch: "nested", branches: ["nested"] } });
      }
      if (pathname === "/api/git/status") return route.fulfill({ json: gitStatus });
      if (pathname === "/api/git/branches") return route.fulfill({ json: { currentBranch: "main", branches: ["main"] } });
      if (pathname === "/api/git/identity") return route.fulfill({ json: { name: "Example", email: "example@example.test", configured: true } });
      if (pathname === "/api/git/diff") return route.fulfill({ json: {
        supported: true, patch: "--- a/changed.txt\n+++ b/changed.txt\n@@ -1 +1,2 @@\n-old line\n+new line\n+second line\n",
      } });
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
        <style>${css}#root{padding:12px}#change-scope-evidence{display:grid;gap:8px;padding:8px 0}</style>
        <div id="root"></div><script src="/bundle.js"></script>` });
    });
    await page.goto("http://run-changes.test/");
    const running = page.getByText("本轮正在运行", { exact: true });
    await running.waitFor();
    const gitTrigger = page.getByRole("button", { name: "Git 工具", exact: true });
    assert.equal(await gitTrigger.getAttribute("title"), "工作区 Git 变更（当前目录所有会话共享）");

    const staleRead = page.waitForResponse(response => new URL(response.url()).pathname === "/api/agent/fixture/changes");
    await page.getByRole("button", { name: "Stop fixture" }).click();
    assert.equal((await (await staleRead).json()).status, "running", "the first read after Stop still sees an unfinished change snapshot");
    assert.equal(await running.isVisible(), true);
    snapshot = { ...identity, status: "aborted", partial: true, uncheckedCount: 24, files: [changedFile, deletedFile] };

    await page.getByText("本轮已停止", { exact: true }).waitFor({ timeout: 6000 });
    const changed = page.getByRole("button", { name: /changed\.txt/ });
    const deleted = page.getByRole("button", { name: /gone\.txt/ });
    await changed.waitFor();
    assert.equal(await running.isVisible(), false);
    const readsAfterSettling = requests;
    await page.waitForTimeout(1250);
    assert.equal(requests, readsAfterSettling, "settled idle runs do not keep polling");

    const summary = page.locator("[data-run-changes-summary]");
    const summaryButton = summary.getByRole("button", { name: /^本轮已更改 2 个文件/ });
    const detail = page.getByRole("region", { name: "本轮文件差异" });
    assert.equal(await summaryButton.getAttribute("aria-label"), "本轮已更改 2 个文件 · 无法确认 24 个路径是否有改动");
    assert.match(await summaryButton.getAttribute("title"), /\+2.*−2/);
    assert.equal(await summaryButton.innerText(), "本轮已更改 2 个文件 · +2 −2");
    assert.equal(await summaryButton.evaluate(button => getComputedStyle(button).borderTopWidth), "0px");
    assert.equal(await summary.evaluate(node => {
      const style = getComputedStyle(node);
      return style.borderTopWidth === "1px" && parseFloat(style.borderRadius) >= 12
        && style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.boxShadow !== "none";
    }), true, "the shared file summary capsule has a visible surface");
    assert.equal(await summaryButton.locator("svg:visible").count(), 2, "file icon and expand arrow");
    const channels = span => span.evaluate(node => {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.fillStyle = getComputedStyle(node).color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    });
    const [addedR, addedG] = await channels(summaryButton.getByText("+2", { exact: true }));
    const [removedR, removedG] = await channels(summaryButton.getByText("−2", { exact: true }));
    assert.ok(addedG > addedR && removedR > removedG, "added lines are green and removed lines red");
    assert.equal(await summaryButton.getAttribute("aria-expanded"), "true");
    if (capture) await summary.screenshot({ path: path.join(capture, "878-summary.png"), animations: "disabled" });
    await detail.getByText("new line", { exact: true }).waitFor();
    const lineNumbers = await detail.locator("[data-diff-line]").evaluateAll(lines => lines.map(line =>
      [...line.querySelectorAll('[class*="lineNumber"]')]
        .filter(number => getComputedStyle(number).display !== "none")
        .map(number => number.textContent)));
    assert.deepEqual(lineNumbers, [["1"], ["1"], ["2"]], "current-run diffs use one line number for each old or new row");
    assert.equal(await changed.getAttribute("aria-current"), "true");

    await page.getByRole("button", { name: "收起文件预览", exact: true }).click();
    assert.equal(await detail.isVisible(), false);
    await changed.click();
    await detail.getByText("new line", { exact: true }).waitFor();
    await page.getByRole("button", { name: "收起文件目录树", exact: true }).click();
    assert.equal(await changed.isVisible(), false);
    assert.equal(await detail.isVisible(), true);
    await page.getByRole("button", { name: "展开文件目录树", exact: true }).click();
    assert.equal(await changed.isVisible(), true);

    const gitPopover = page.getByRole("dialog", { name: "Git 工具", exact: true });
    const gitChanges = gitPopover.getByRole("button", { name: /^工作区更改/ });
    await gitTrigger.click();
    await gitPopover.getByText("主工作区", { exact: true }).waitFor();
    const scopeHint = gitPopover.getByText("查看当前 Git 工作区的全部未提交变更。同一工作区的会话共享。", { exact: true });
    const scopeHintId = await scopeHint.getAttribute("id");
    assert.ok(scopeHintId);
    assert.equal(await gitChanges.getAttribute("aria-describedby"), scopeHintId);
    assert.match(await gitChanges.textContent(), /\+8.*−3/);
    if (capture) await gitPopover.screenshot({ path: path.join(capture, "595-workspace-git.png"), animations: "disabled" });
    await gitChanges.click();
    const review = page.locator("#workspace-review-fixture");
    const workspaceCount = review.getByText("工作区 3 个变更", { exact: true });
    await workspaceCount.waitFor();
    const commitPanel = review.getByRole("region", { name: "提交或推送" });
    assert.equal(await commitPanel.count(), 0, "opening review leaves the diff unobstructed");
    await review.getByRole("button", { name: "提交或推送", exact: true }).first().click();
    await commitPanel.waitFor();
    const generate = commitPanel.getByRole("button", { name: "生成中文说明" });
    assert.equal(await generate.isDisabled(), true, "no staged changes");
    assert.deepEqual(generationRequests, []);
    await commitPanel.getByRole("button", { name: "收起提交区", exact: true }).click();
    await commitPanel.waitFor({ state: "detached" });
    assert.ok(await workspaceCount.evaluate(count => count.getBoundingClientRect().top >= count.previousElementSibling.getBoundingClientRect().bottom),
      "the workspace count has its own line under the branch name");
    assert.equal(await summaryButton.isVisible(), true, "the run and workspace counts use separate labels and sources");
    const nestedFile = review.getByRole("treeitem").filter({ hasText: "workspace-notes.md" });
    const folderLabel = nestedFile.getByText("…/main/ets", { exact: true });
    await folderLabel.waitFor();
    assert.equal(await folderLabel.evaluate(element => element.parentElement.title), "entry/src/main/ets/workspace-notes.md");
    assert.equal(await folderLabel.evaluate(element => getComputedStyle(element).direction), "ltr");
    assert.ok(await folderLabel.evaluate(element => element.getBoundingClientRect().top >= element.previousElementSibling.getBoundingClientRect().bottom));
    if (capture) {
      await nestedFile.screenshot({ path: path.join(capture, "633-review-path.png"), animations: "disabled" });
      await page.locator("#change-scope-evidence").screenshot({ path: path.join(capture, "595-workspace-and-run.png"), animations: "disabled" });
    }
    await review.getByRole("button", { name: "切换审阅目录" }).click();
    const picker = page.locator(".directory-picker-panel");
    const choose = picker.getByRole("button", { name: "选择此文件夹" });
    await picker.getByText("src", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value.endsWith("/src"));
    await choose.click();
    await picker.getByText("请选择当前工作区或工作区内的 Git 子仓库根目录。").waitFor();
    await picker.getByText("child", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value.endsWith("/child"));
    await choose.click();
    await review.getByText("nested", { exact: true }).first().waitFor();
    await review.getByRole("treeitem").filter({ hasText: "inner.txt" }).waitFor();
    assert.equal(await nestedFile.count(), 0);
    const reopenReview = async () => {
      await summaryButton.click();
      await review.waitFor({ state: "detached" });
      await gitTrigger.click();
      await gitChanges.click();
    };
    await reopenReview();
    await review.getByRole("treeitem").filter({ hasText: "inner.txt" }).waitFor();
    const directoryButton = review.getByRole("button", { name: "切换审阅目录" });
    assert.equal(await directoryButton.getAttribute("title"), workspace + "/child");
    if (process.env.PIORA_ISSUE_SCREENSHOTS) await review.screenshot({
      path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "886-review.png"), animations: "disabled",
    });
    await review.getByRole("button", { name: "提交或推送", exact: true }).first().click();
    const draft = commitPanel.getByRole("textbox", { name: "提交说明" });
    await generate.click();
    await commitPanel.getByText("请先在模型设置中配置可用模型。").waitFor();
    await generate.click();
    await commitPanel.getByText("正在生成提交说明…").waitFor();
    await draft.fill("保留我的草稿");
    releaseGeneration.resolve();
    await generate.click();
    await commitPanel.getByRole("button", { name: "使用这条说明" }).waitFor();
    assert.equal(await draft.inputValue(), "保留我的草稿");
    if (process.env.PIORA_ISSUE_SCREENSHOTS) await commitPanel.screenshot({
      path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "903-preview.png"), animations: "disabled",
    });
    await commitPanel.getByRole("button", { name: "使用这条说明" }).click();
    assert.equal(await draft.inputValue(), "更新变更记录并保留原有内容");
    await draft.fill("");
    await generate.click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="提交说明"]')?.value === "更新变更记录并保留原有内容");
    assert.deepEqual(generationRequests, Array.from({ length: 4 }, () => ({ cwd: workspace + "/child" })));
    if (process.env.PIORA_ISSUE_SCREENSHOTS) await commitPanel.screenshot({
      path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "903-message.png"), animations: "disabled",
    });
    await draft.fill("可再次编辑");
    assert.equal(await draft.inputValue(), "可再次编辑");
    await commitPanel.getByRole("button", { name: "收起提交区", exact: true }).click();
    await review.getByRole("button", { name: "返回工作区" }).click();
    await workspaceCount.waitFor();
    await reopenReview();
    await workspaceCount.waitFor();
    assert.equal(await directoryButton.getAttribute("title"), workspace);
    await nestedFile.waitFor();
    await summaryButton.click();
    await review.waitFor({ state: "hidden" });
    await detail.getByText("new line", { exact: true }).waitFor();

    await summaryButton.click();
    await detail.waitFor({ state: "hidden" });
    assert.equal(await summaryButton.getAttribute("aria-expanded"), "false");
    await summaryButton.click();
    await detail.getByText("new line", { exact: true }).waitFor();
    await deleted.click();
    await detail.getByText("deleted from this run", { exact: true }).waitFor();
    assert.equal(await deleted.getAttribute("aria-current"), "true");
    assert.equal(await detail.getByRole("button", { name: "打开文件", exact: true }).count(), 0);
    assert.deepEqual(requestedDiffs.at(-1), ["run", deletedFile.path]);

    await page.setViewportSize({ width: 500, height: 740 });
    const rail = page.getByRole("button", { name: "本轮修改的文件" });
    await rail.click();
    await changed.click();
    await detail.getByText("new line", { exact: true }).waitFor();
    assert.equal(await rail.getAttribute("aria-expanded"), "false");
    await summary.getByRole("button", { name: "隐藏本轮变更摘要" }).click();
    await summary.waitFor({ state: "hidden" });
    assert.equal(await detail.isVisible(), true, "hiding the summary leaves the open review accessible");

    await page.setViewportSize({ width: 1000, height: 750 });
    await page.reload();
    await page.getByText("本轮已停止", { exact: true }).waitFor();
    assert.equal(await summary.count(), 0, "a reload preserves dismissal for the same run");
    await page.getByRole("button", { name: "Next run" }).click();
    await changed.waitFor({ state: "hidden" });
    assert.equal(await detail.count(), 0, "the previous run is hidden while its replacement is starting");
    snapshot = { ...identity, runId: "run-next", startedAt: 2, status: "running", partial: true, uncheckedCount: 1, files: [changedFile] };
    const nextSummary = summary.getByRole("button", { name: /^本轮已更改 1 个文件/ });
    await nextSummary.waitFor({ timeout: 7000 });
    await detail.getByText("new line", { exact: true }).waitFor();
    assert.deepEqual(requestedDiffs.at(-1), ["run-next", changedFile.path]);

    await page.getByRole("button", { name: "Empty run" }).click();
    await summary.waitFor({ state: "hidden" });
    snapshot = { ...identity, runId: "run-empty", startedAt: 3, status: "complete", files: [] };
    await page.getByText("本轮没有文件内容变化。", { exact: true }).first().waitFor();
    assert.equal(await summary.count(), 0);
    await page.getByRole("button", { name: "Other chat" }).click();
    await page.getByText("这个会话还没有本轮文件记录。", { exact: true }).first().waitFor();
    assert.equal(await summary.count(), 0);
    await gitTrigger.click();
    assert.match(await gitChanges.textContent(), /\+8.*−3/, "another chat in the same workspace shares the Git totals");
    await gitChanges.click();
    await workspaceCount.waitFor();
    assert.equal(await summary.count(), 0, "opening workspace review does not restore another chat's run summary");

    await page.evaluate(() => localStorage.setItem("pi-locale", "en"));
    snapshot = { ...identity, runId: "run-english", startedAt: 4, status: "complete", files: [changedFile, deletedFile] };
    await page.reload();
    await page.getByRole("tab", { name: "This run 2" }).waitFor();
    assert.equal(await summary.getByRole("button", { name: "Changed 2 files this run", exact: true }).innerText(),
      "Changed 2 files this run · +2 −2", "confirmed changes are visible without hovering even when every path was checked");
    const englishGitTrigger = page.getByRole("button", { name: "Git tools", exact: true });
    assert.equal(await englishGitTrigger.getAttribute("title"), "Workspace Git changes (shared across all chats in this directory)");
    await englishGitTrigger.click();
    const englishGitPopover = page.getByRole("dialog", { name: "Git tools", exact: true });
    await englishGitPopover.getByText("View all uncommitted changes in this Git workspace. Chats in the same workspace share this view.", { exact: true }).waitFor();
    await englishGitPopover.getByRole("button", { name: /^Workspace changes/ }).click();
    await review.getByText("3 workspace changes", { exact: true }).waitFor();

    snapshot = { ...identity, runId: "run-unchecked", startedAt: 5, status: "complete", partial: true, uncheckedCount: 2,
      scanSummary: { checked: 629, reason: "budget_exhausted" },
      uncheckedPaths: [{ path: "C:/fixture/builds/large.bin", reason: "too_large" }, { path: "C:/fixture/reports", reason: "not_a_file" }], files: [] };
    await page.reload();
    const unchecked = summary.getByRole("button", { name: "Could not verify changes for 2 paths" });
    await unchecked.waitFor();
    await page.getByText("Checked 629 paths before reaching the read limit. Other paths are excluded.").waitFor();
    assert.doesNotMatch(await unchecked.innerText(), /Changed/);
    const notice = page.locator("#file-panel details").filter({ hasText: "Could not verify changes for 2 paths" });
    await notice.locator("summary").click();
    await notice.getByText("builds/large.bin", { exact: true }).waitFor();
    assert.match(await notice.locator("li").first().innerText(), /per-file size limit/);
    assert.match(await notice.locator("li").last().innerText(), /reports[\s\S]*non-regular file/);
    assert.equal(await notice.getByRole("button").count(), 0, "an unverified path never becomes a diff action");
    if (capture) await notice.screenshot({ path: path.join(capture, "878-paths.png"), animations: "disabled" });
    await page.getByText("No file changes could be confirmed.", { exact: true }).waitFor();
    snapshot = { ...identity, runId: "run-mixed", startedAt: 6, status: "complete", partial: true, uncheckedCount: 2, files: [changedFile, pendingFile, binaryFile] };
    await page.reload();
    const mixedSummary = summary.getByRole("button", { name: /Changed 3 files this run · 1 viewable · 1 on demand · 1 unavailable · Could not verify changes for 2 paths/ });
    await mixedSummary.waitFor();
    assert.equal(await mixedSummary.innerText(), "Changed 3 files this run · +2 −1");
    const filePanel = page.locator("#file-panel");
    const pending = filePanel.getByRole("button", { name: /later\.txt.*On demand/ });
    const binary = filePanel.getByRole("button", { name: /image\.bin.*Unavailable/ });
    await pending.waitFor();
    await binary.waitFor();
    assert.match(await binary.getAttribute("title"), /Binary files cannot be displayed/);
    if (capture) await page.screenshot({ path: path.join(capture, "602-mixed-file-changes.png"), animations: "disabled" });
    await pending.click();
    const englishDetail = page.getByRole("region", { name: "File changes from this run" });
    await englishDetail.getByRole("status").filter({ hasText: "Loading diff" }).waitFor();
    pendingDiffResponse.resolve();
    await englishDetail.getByText("reconstructed line", { exact: true }).waitFor();
    assert.deepEqual(requestedDiffs.at(-1), ["run-mixed", pendingFile.path]);
    pendingLine = "revised on-demand line";
    snapshot = { ...snapshot, files: [changedFile, { ...pendingFile, patchRevision: "deferred:live-revision" }, binaryFile] };
    await englishDetail.getByText(pendingLine, { exact: true }).waitFor({ timeout: 7000 });
    assert.equal(await mixedSummary.isVisible(), true, "the on-demand revision invalidates the diff without changing its count");
    await binary.click();
    await englishDetail.getByText("Binary files cannot be displayed as line-by-line text diffs.", { exact: true }).waitFor();
    assert.equal(requestedDiffs.some(([, file]) => file === binaryFile.path), false);
    assert.deepEqual(pageErrors, []);
  } finally {
    pendingDiffResponse.resolve();
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
