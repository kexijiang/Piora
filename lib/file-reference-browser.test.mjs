import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { createJiti } from "jiti";
import { workbookFixture } from "./file-preview/fixtures/workbook.mjs";
import { NextRequest } from "next/server.js";
const require = createRequire(import.meta.url), { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const { GET: readLocalFile } = await createJiti(import.meta.url, { alias: { "@": repo } }).import("../app/api/files/[...path]/route.ts");
const { GET: searchLocalFiles } = await createJiti(import.meta.url, { alias: { "@": repo } }).import("../app/api/file-index/route.ts");
const { buildSessionContext, getSessionEntries } = await createJiti(import.meta.url, { alias: { "@": repo } }).import("./session-reader.ts");

test("reply references open real source rows, preserve locations and expose missing-file errors", { timeout: 120000 }, async () => {
  // Keep fixtures outside OS temp directories so the process-file filter does not hide deliverables.
  const directory = await mkdtemp(path.join(repo, "piora-file-reference-test-")); let browser;
  const previousRoots = globalThis.__piAllowedRootsCache;
  const previousSessions = globalThis.__piSessionPathCache;
  const sessionId = "ac030047-89ab-4cde-8f01-234567890abc";
  try {
    const workspace = path.join(directory, "Workspace").replaceAll("\\", "/");
    await mkdir(path.join(workspace, "src"), { recursive: true });
    const relativeFile = path.join(workspace, "src/generated.browser.test.mjs");
    await writeFile(relativeFile, "export const relativeReplyFile = true;\n");
    const spreadsheet = path.join(workspace, "report.xlsx");
    const binary = path.join(workspace, "unknown.data");
    const executable = path.join(workspace, "tool.exe");
    const blocked = path.join(directory, "blocked.xlsx");
    const workbook = await workbookFixture();
    await writeFile(spreadsheet, workbook);
    const referenced = path.join(directory, "card-会话.xlsx");
    await writeFile(referenced, workbook);
    const sessionFile = path.join(directory, "session.jsonl");
    const artifact = path.join(directory, "外部 报告", "card-result.md");
    await mkdir(path.dirname(artifact));
    await writeFile(artifact, "# 工具确认的外部报告");
    await writeFile(path.join(workspace, "card-result.md"), "# 同名旧报告");
    const timestamp = "2026-01-01T00:00:00.000Z";
    await writeFile(sessionFile, [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: workspace },
      { type: "message", id: "11abcdef", parentId: null, timestamp, message: { role: "assistant", content: referenced } },
      { type: "message", id: "21abcdef", parentId: "11abcdef", timestamp, message: { role: "user", content: "读报告" } },
      { type: "message", id: "31abcdef", parentId: "21abcdef", timestamp, message: { role: "assistant", content: [
        { type: "toolCall", name: "read", id: "read-813", arguments: { path: artifact } },
      ] } },
      { type: "message", id: "41abcdef", parentId: "31abcdef", timestamp, message: { role: "toolResult", toolName: "read",
        toolCallId: "read-813", isError: false, content: [{ type: "text", text: "# 工具确认的外部报告" }] } },
      { type: "message", id: "51abcdef", parentId: "41abcdef", timestamp, message: { role: "assistant", content: [
        { type: "text", text: "查看 [本轮报告](card-result.md) 或 card-result.md。示例文件 future.pdf 暂未创建。" },
      ] } },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
    globalThis.__piSessionPathCache = new Map([[sessionId, sessionFile]]);
    const history = buildSessionContext(getSessionEntries(sessionFile), "51abcdef");
    await writeFile(binary, Buffer.from([0, 255, 0, 1]));
    await writeFile(executable, Buffer.from([77, 90, 0, 0]));
    await writeFile(blocked, "outside the allowed file roots");
    const proposals = ["openspec/change-a/proposal.md", "openspec/change-a/design.md", "openspec/change-b/design.md"].map(file => path.join(workspace, file));
    for (const file of proposals) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, `# ${file}\nunique-file-recovery-${path.basename(path.dirname(file))}`); }
    const generatedDirectory = path.join(directory, "Generated Files");
    await mkdir(generatedDirectory);
    const generatedFile = path.join(generatedDirectory, "reply.browser.test.mjs");
    await writeFile(generatedFile, "export const generatedReplyFile = true;\n");
    const exportsDir = path.join(workspace, "交付 文件");
    await mkdir(exportsDir);
    const cardText = path.join(exportsDir, "card-说明.md");
    const cardAbsolute = path.join(generatedDirectory, "card-绝对路径#1%20.md");
    const cardSheet = path.join(exportsDir, "card-明细 表.xlsx");
    const cardArchive = path.join(generatedDirectory, "card-压缩包.zip");
    const duplicates = ["change-a", "change-b"].map(folder => path.join(workspace, "openspec", folder, "card-重复.xlsx"));
    await writeFile(cardText, "# 当前会话的交付文档");
    await writeFile(cardAbsolute, "# 绝对路径的外部文档");
    await writeFile(cardArchive, Buffer.from([80, 75, 0, 1]));
    for (const file of [cardSheet, ...duplicates]) await writeFile(file, workbook);
    const cardReply = [
      "[相对文档](./交付%20文件/card-说明.md)",
      `[绝对文档](${pathToFileURL(cardAbsolute).href})`,
      "[缺少父目录的表格](card-明细%20表.xlsx)",
      `[绝对路径压缩包](${encodeURI(cardArchive.replaceAll("\\", "/"))})`,
      "[同名表格](card-重复.xlsx)",
      `[会话引用](${pathToFileURL(referenced).href})`,
    ].join("\n\n");
    globalThis.__piAllowedRootsCache = { roots: new Set([workspace, generatedDirectory].map(file => file.replaceAll("\\", "/"))), expiresAt: Date.now() + 300_000 };
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    const commandText = String.raw`adb uninstall <app.package> & adb install "D:\bak\app-china-normal-<vendor>-release-formal.apk" & adb shell pm clear <app.package>.launcher`;
    const reply = commandText + "\n\n逻辑在 features/voice/PushTalkComponent.ets:236。\n\n`common/corebase/VoiceReportConstNew.ets:216:5`\n\n[C:/My Project/src/absolute.ts:42:3](C:/My%20Project/src/absolute.ts:42:3)\n\n`../outside.ts:2`\n\n`src/missing.ts:9`"
      + `\n\n文件在 ${process.platform === "win32" ? generatedFile : `\`${generatedFile}\``}，请打开。\n\n相对文件在 src/generated.browser.test.mjs，请打开。\n\n\`proposal.md:2\`\n\n\`design.md:2\`\n\n[spreadsheet](report.xlsx) [binary](unknown.data) [executable](tool.exe) [blocked](${encodeURI(blocked.replaceAll("\\", "/"))})`;
    await writeFile(path.join(directory, "entry.tsx"), `
import {useState} from "react";import {createRoot} from "react-dom/client";
import {MarkdownBody} from "@/components/MarkdownBody";import {FileViewer} from "@/components/FileViewer";
import {I18nProvider,useI18n} from "@/hooks/useI18n";import {resolveFileReferenceTarget} from "@/lib/file-references";
import {PioraMessageHost} from "@/components/PioraMessage";import {openChatFile} from "@/components/file-viewer/open-chat-file";
import {ReplyFiles} from "@/components/message-view/ReplyFiles";
import {ChatHistory} from "@/components/ChatHistory";
import {useRef} from "react";
const history=${JSON.stringify(history)};
function Turn({open}) {
  const scroll=useRef(null), last=useRef(null), pending=useRef(false), handle=useRef(null);
  const [visible,setVisible]=useState(false);
  window.showHistory=()=>setVisible(true);
  return visible && <section id="real-history" ref={scroll} style={{height:520,overflow:"auto"}}>
    <ChatHistory {...history} cwd={cwd} sessionId={${JSON.stringify(sessionId)}} onOpenFile={open}
      busy={false} streaming={false} isNew={false} forkingEntryId={null} highlightedEntryId={null}
      scrollContainer={scroll} lastUserMsgRef={last} pendingScrollToUserRef={pending} handleRef={handle} />
  </section>;
}
const cwd=${JSON.stringify(workspace)};
function App(){const [target,setTarget]=useState(null),[error,setError]=useState("");const {t}=useI18n();const open=(value,options)=>{const next=resolveFileReferenceTarget(value,cwd);if(!next){setError("路径超出当前工作区："+value);return;}setError("");window.opened=next;void openChatFile(next.filePath,preferBuiltIn=>setTarget({...next,sourceSessionId:options?.sourceSessionId,preferBuiltIn,key:Date.now()}),t);};
return <><main><article><MarkdownBody className="markdown-assistant-message" cwd={cwd} onOpenFile={open}>{${JSON.stringify(reply)}}</MarkdownBody><textarea aria-label="Message draft" defaultValue="keep my draft"/>{error&&<p role="alert">{error}</p>}
<ReplyFiles cwd={cwd} sessionId={${JSON.stringify(sessionId)}} onOpenFile={open}>
  <MarkdownBody className="markdown-assistant-message" cwd={cwd} onOpenFile={open}>{${JSON.stringify(cardReply)}}</MarkdownBody>
</ReplyFiles>
<Turn open={open}/>
</article><aside>{target&&<FileViewer key={target.filePath} sourceSessionId={target.sourceSessionId} filePath={target.filePath} cwd={cwd} revealLine={target.line} revealColumn={target.column} revealKey={target.key} preferBuiltIn={target.preferBuiltIn} active initialDisplayMode={target.filePath.endsWith(".md")?undefined:"source"} onOpenFile={(filePath,location)=>{window.recovered={filePath,...location};setTarget({filePath,...location,key:Date.now()})}}/>}</aside></main><PioraMessageHost/></>;}
createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "") + await readFile(path.join(repo, "components/FileEditor.module.css"), "utf8")
      + await readFile(path.join(repo, "components/file-viewer/PreviewShell.module.css"), "utf8")
      + await readFile(path.join(repo, "components/ChatContentContextMenu.module.css"), "utf8");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => { window.EventSource = class { close() {} addEventListener() {} removeEventListener() {} }; localStorage.setItem("pi-locale", "zh-CN"); });
    await page.addInitScript(() => {
      window.revealed = [];
      window.openedExternal = [];
      window.piDesktop = {
        clipboard: { writeText: async text => { window.copied = text; } },
        revealPath: async path => { window.revealed.push(path); return !window.failReveal; },
        openPath: async path => { window.openedExternal.push(path); return !window.failOpen; },
      };
    });
    await page.route("http://references.test/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/file-index") {
        const response = await searchLocalFiles(new NextRequest(route.request().url()));
        return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
      }
      if (url.pathname.startsWith("/api/files/")) {
        const filename = decodeURIComponent(url.pathname);
        if (filename.includes("/card-") || [generatedFile, relativeFile, spreadsheet, binary, executable, blocked, ...proposals].some(file => filename.slice("/api/files/".length) === file.replaceAll("\\", "/").replace(/^\/+/, ""))) {
          const response = await readLocalFile(new NextRequest(route.request().url()), { params: Promise.resolve({ path: url.pathname.slice("/api/files/".length).split("/").map(decodeURIComponent) }) });
          return route.fulfill({ status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body: Buffer.from(await response.arrayBuffer()) });
        }
        return route.fulfill(filename.includes("missing.ts") || filename.endsWith("/proposal.md") || filename.endsWith("/design.md") ? { status: 404, json: { error: "File not found" } } : { json: { content: Array.from({ length: 300 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n"), language: "typescript", size: 9000, version: "fixture", mtime: new Date().toISOString() } });
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { supported: false, shortcuts: [], commands: [] } });
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(url.pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}body{margin:0}main{display:grid;grid-template-columns:1fr 1fr;height:760px}article{padding:24px;min-width:0}aside{height:600px;min-width:0}</style><div id="root"></div><script src="/bundle.js"></script>` });
    });
    await page.goto("http://references.test/");
    await page.locator('.markdown-code-block pre').waitFor();
    assert.equal(await page.locator('.markdown-code-block pre code').evaluate(node => {
      const copy = node.cloneNode(true);
      copy.querySelectorAll('.react-syntax-highlighter-line-number').forEach(number => number.remove());
      return copy.textContent.trimEnd();
    }), commandText, 'display-only command recognition preserves the complete literal text');
    const originalUrl = page.url();
    for (const [label, filePath, line, column] of [["features/voice/PushTalkComponent.ets:236", `${workspace}/features/voice/PushTalkComponent.ets`, 236], ["common/corebase/VoiceReportConstNew.ets:216:5", `${workspace}/common/corebase/VoiceReportConstNew.ets`, 216, 5], ["C:/My Project/src/absolute.ts:42:3", "C:/My Project/src/absolute.ts", 42, 3]]) {
      await page.getByRole("link", { name: label, exact: true }).click();
      await page.waitForFunction(path => window.opened?.filePath === path, filePath);
      assert.deepEqual(await page.evaluate(() => window.opened), { filePath, line, ...(column ? { column } : {}) });
      // Highlight expires after 1.6s; assert highlighting and scroll position in
      // one browser observation so a slow host cannot lose it between calls.
      const visibleHighlight = () => page.waitForFunction(expectedLine => {
        const row = document.querySelector(`.file-source-line[data-line-number="${expectedLine}"].search-reveal-line`);
        if (!row) return false;
        const viewport = row.closest(".file-viewer-content").getBoundingClientRect(), rect = row.getBoundingClientRect();
        return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
      }, line, { timeout: 15000 });
      try { await visibleHighlight(); }
      catch (error) { console.error({ errors, state: await page.evaluate(() => ({ text: document.body.innerText.slice(0, 500), rows: document.querySelectorAll(".file-source-line").length, highlights: document.querySelectorAll(".search-reveal-line").length, editors: document.querySelectorAll(".cm-editor").length })) }); throw error; }
      assert.equal(page.url(), originalUrl); assert.equal(await page.getByLabel("Message draft").inputValue(), "keep my draft");
    }
    await page.getByRole("link", { name: generatedFile, exact: true }).click();
    await page.waitForFunction(path => window.opened?.filePath === path, generatedFile.replaceAll("\\", "/"));
    assert.deepEqual(await page.evaluate(() => window.opened), { filePath: generatedFile.replaceAll("\\", "/") });
    await page.waitForFunction(() => document.querySelector('.file-source-line[data-line-number="1"]')?.textContent.includes("export const generatedReplyFile = true;"));
    assert.equal(page.url(), originalUrl, "a real generated file opens in the side pane");
    assert.equal(await page.getByLabel("Message draft").inputValue(), "keep my draft");
    await page.getByRole("link", { name: "src/generated.browser.test.mjs", exact: true }).click();
    await page.waitForFunction(path => window.opened?.filePath === path, relativeFile.replaceAll("\\", "/"));
    assert.deepEqual(await page.evaluate(() => window.opened), { filePath: relativeFile.replaceAll("\\", "/") });
    await page.waitForFunction(() => document.querySelector('.file-source-line[data-line-number="1"]')?.textContent.includes("export const relativeReplyFile = true;"));
    await page.getByRole("link", { name: "../outside.ts:2", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "路径超出当前工作区" }).waitFor();
    await page.getByRole("link", { name: "src/missing.ts:9", exact: true }).click();
    await page.getByText("引用的文件在此路径下不存在。", { exact: true }).waitFor();
    await page.getByRole("button", { name: "在项目中搜索此文件名", exact: true }).waitFor();
    await page.getByRole("link", { name: "proposal.md:2", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.file-source-line[data-line-number="2"]')?.textContent.includes("unique-file-recovery-change-a"));
    await page.getByRole("link", { name: "design.md:2", exact: true }).click();
    const choices = page.getByRole("group", { name: "选择要打开的文件" });
    await choices.waitFor();
    assert.equal(await choices.getByRole("button").count(), 2, "duplicate basenames require an explicit choice");
    await choices.getByRole("button", { name: "openspec/change-b/design.md", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.file-source-line[data-line-number="2"]')?.textContent.includes("unique-file-recovery-change-b"));
    assert.deepEqual(await page.evaluate(() => window.recovered), { filePath: proposals[2].replaceAll("\\", "/"), line: 2, column: undefined });
    assert.equal(await page.getByLabel("Message draft").inputValue(), "keep my draft");
    const pane = page.locator("aside");
    const openExternal = pane.getByRole("button", { name: "使用系统默认应用打开", exact: true });
    await page.getByRole('link', { name: 'spreadsheet', exact: true }).click();
    await pane.getByRole("table", { name: "明细" }).waitFor();
    await pane.getByText("中文测试", { exact: true }).waitFor();
    await pane.getByText("公式无缓存结果", { exact: true }).waitFor();
    assert.equal(await pane.locator("td[data-formula]").count(), 2);
    assert.equal(await pane.locator("tr").count(), 201);
    assert.equal(await pane.getByRole("columnheader", { name: "AX" }).count(), 1);
    assert.ok(await pane.locator(".grid").evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth > el.clientWidth));
    await pane.getByRole("tab", { name: "Summary" }).click();
    await pane.getByText("第二页").waitFor();
    await pane.getByRole("button", { name: "复制预览表格" }).click();
    await page.waitForFunction(() => window.copied === "\t\n\t第二页");
    assert.equal(await page.evaluate(() => window.openedExternal.length), 0, "previewing a workbook cannot launch a system app");
    await openExternal.click();
    await page.waitForFunction(() => window.openedExternal.length === 1);
    assert.equal(await page.evaluate(() => window.openedExternal[0]), spreadsheet.replaceAll('\\', '/'));
    await pane.getByText('已使用系统默认应用打开', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '仍然尝试内置打开', exact: true }).count(), 0);
    await page.getByRole('link', { name: 'binary', exact: true }).click();
    await page.waitForFunction(() => window.openedExternal.length === 2);
    assert.equal(await page.evaluate(() => window.openedExternal[1]), binary.replaceAll('\\', '/'));
    await page.getByRole('link', { name: 'executable', exact: true }).click();
    await page.waitForFunction(() => window.revealed.length === 1);
    assert.equal(await page.evaluate(() => window.revealed[0]), executable.replaceAll('\\', '/'));
    assert.equal(await page.evaluate(() => window.openedExternal.length), 2, 'executable files must never auto-launch via openPath');
    await page.getByRole('link', { name: 'blocked', exact: true }).click();
    await page.getByText(/文件不在允许访问的工作区内/).waitFor();
    assert.equal(await page.evaluate(() => window.openedExternal.length), 2, 'denied metadata never reaches native openPath');
    assert.equal(await page.evaluate(() => window.revealed.length), 1, 'denied metadata never reaches native reveal');
    await page.evaluate(() => { window.failOpen = true; });
    await page.getByRole('link', { name: 'spreadsheet', exact: true }).click();
    await openExternal.click();
    await pane.getByText('无法调起系统默认应用打开此文件，请检查文件是否存在或系统是否已关联默认应用。').waitFor();
    assert.equal(await pane.getByRole("table").count(), 1);
    assert.equal(await page.getByRole('button', { name: '仍然尝试内置打开', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.openedExternal.length), 3, 'failure never triggers a second desktop call');
    await page.evaluate(() => { window.failOpen = false; });
    const expandReplyFiles = page.getByRole("button", { name: /^展开其余 \d+ 个文件$/ });
    await page.locator(".replyCard").first().waitFor();
    if (await expandReplyFiles.isVisible()) await expandReplyFiles.click();
    const card = name => page.locator(".replyCard").filter({ hasText: name });
    await card("card-会话.xlsx").getByRole("button", { name: "预览", exact: true }).click();
    await pane.getByText(/当前会话仅可读取此文件/).waitFor();
    await pane.getByRole("tab", { name: "Summary" }).click();
    await pane.getByText("第二页").waitFor();
    assert.equal(await openExternal.count(), 0);
    assert.equal(await page.evaluate(() => window.revealed.length), 1, "preview does not automatically reveal a reference");
    await pane.getByRole("button", { name: "在文件资源管理器中打开" }).click();
    await page.waitForFunction(() => window.revealed.length === 2);
    assert.equal(await page.evaluate(() => window.revealed.at(-1)), referenced.replaceAll("\\", "/"));
    assert.ok((await pane.locator("a[download]").getAttribute("href")).endsWith("sessionId=" + sessionId));
    if (process.env.PIORA_ISSUE_SCREENSHOTS) await pane.screenshot({ path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "876-preview.png") });
    const referenceMenu = card("card-会话.xlsx").getByRole("button", { name: "文件操作" });
    await referenceMenu.scrollIntoViewIfNeeded();
    await referenceMenu.click();
    await page.getByRole("menu", { name: "文件操作" }).waitFor();
    assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["在 Piora 中预览", "下载文件", "在文件资源管理器中打开", "复制路径"]);
    const reveal = page.getByRole("menuitem", { name: "在文件资源管理器中打开" });
    if (process.env.PIORA_ISSUE_SCREENSHOTS) {
      await page.getByRole("menu", { name: "文件操作" }).screenshot({ path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "876-menu.png") });
    }
    await reveal.click();
    await page.waitForFunction(() => window.revealed.length === 3);
    assert.equal(await page.evaluate(() => window.revealed.at(-1)), referenced.replaceAll("\\", "/"));
    await card("card-说明.md").getByRole("button", { name: "预览", exact: true }).click();
    await page.locator("aside").getByText("当前会话的交付文档", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.opened.filePath), cardText.replaceAll("\\", "/"));
    await card("card-绝对路径#1%20.md").locator(".replyDetails").click();
    await page.locator("aside").getByText("绝对路径的外部文档", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.opened.filePath), cardAbsolute.replaceAll("\\", "/"));
    assert.equal(await page.evaluate(() => window.openedExternal.length), 3, "preview never launches a desktop app");
    await card("card-明细 表.xlsx").getByRole("button", { name: "预览", exact: true }).click();
    await pane.getByRole("table", { name: "明细" }).waitFor();
    assert.equal(await page.evaluate(() => window.openedExternal.length), 3);
    await openExternal.click();
    await page.waitForFunction(() => window.openedExternal.length === 4);
    await card("card-压缩包.zip").locator(".replyDetails").click();
    await page.waitForFunction(() => window.openedExternal.length === 5);
    await card("card-重复.xlsx").getByRole("button", { name: "预览", exact: true }).click();
    const duplicateFiles = card("card-重复.xlsx").getByRole("group", { name: "选择要打开的文件" });
    await duplicateFiles.waitFor();
    assert.equal(await page.evaluate(() => window.openedExternal.length), 5, "ambiguous external files require a choice");
    await duplicateFiles.getByRole("button", { name: "openspec/change-b/card-重复.xlsx", exact: true }).click();
    await page.waitForFunction(path => window.opened.filePath === path, duplicates[1].replaceAll("\\", "/"));
    await pane.getByRole("table", { name: "明细" }).waitFor();
    await openExternal.click();
    await page.waitForFunction(() => window.openedExternal.length === 6);
    assert.deepEqual(await page.evaluate(() => window.openedExternal.slice(3)), [cardSheet, cardArchive, duplicates[1]].map(file => file.replaceAll("\\", "/")));
    assert.equal(await page.locator(".replyCard [data-error]").count(), 0);
    await page.evaluate(() => window.showHistory());
    const turn = page.locator('#real-history [data-chat-entry-id="51abcdef"]');
    const result = turn.locator(".replyCard");
    await result.getByText("card-result.md", { exact: true }).waitFor();
    assert.equal(await result.count(), 1, "the explicit link and mention share a card, future.pdf stays text");
    assert.equal(await result.getAttribute("data-chat-file-path"), artifact.replaceAll("\\", "/"));
    await turn.getByRole("link", { name: "本轮报告" }).click();
    await page.locator("aside").getByText("工具确认的外部报告", { exact: true }).waitFor();
    assert.equal(await page.locator("aside").getByText("同名旧报告").count(), 0);
    assert.equal(await result.getAttribute("data-chat-file-access"), "reference");
    for (const source of [turn.getByRole("link", { name: "本轮报告" }), result.locator(".replyDetails")]) {
      await source.click({ button: "right" });
      await reveal.click();
      await reveal.waitFor({ state: "hidden" });
    }
    assert.deepEqual(await page.evaluate(() => window.revealed.slice(3)), Array(2).fill(artifact.replaceAll("\\", "/")));
    assert.equal(await page.evaluate(() => window.openedExternal.length), 6, "neither reveal launches the referenced file");
    await rm(artifact);
    await turn.getByRole("link", { name: "本轮报告" }).click({ button: "right" });
    const denied = page.waitForResponse(r => r.url().includes("reveal=1") && r.status() === 404);
    await reveal.click();
    await denied;
    assert.equal(await page.evaluate(() => window.revealed.length), 5, "deleted file must be rechecked before every native reveal");
    await page.keyboard.press("Escape");
    await result.getByRole("button", { name: "预览", exact: true }).click();
    await result.getByText("引用的文件在此路径下不存在。").waitFor();
    assert.equal(await page.evaluate(() => window.opened.filePath), artifact.replaceAll("\\", "/"), "a removed file never falls back to its namesake");
    assert.equal(page.url(), originalUrl);
    assert.equal(await page.getByLabel("Message draft").inputValue(), "keep my draft");
    assert.deepEqual(errors, []);
  } finally { globalThis.__piSessionPathCache = previousSessions; globalThis.__piAllowedRootsCache = previousRoots; await browser?.close(); await rm(directory, { recursive: true, force: true }); }
});
