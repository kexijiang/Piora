import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const { deleteSessionMessageEntries } = await createJiti(import.meta.url).import("./session-message-delete.ts");

test("message hover actions preserve deletion and command dialogs stay centered and dismissible", { timeout: 120000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-message-delete-ui-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    // Operation cards are not rendered by this message-only fixture. Their
    // stylesheet is exercised by ChatCommands.browser.test.mjs.
    await writeFile(path.join(directory, "css-loader.cjs"), 'module.exports=()=>"export default {}"');
    // Keep real message action rows; only unrelated rich renderers are stubbed.
    await writeFile(path.join(directory, "message.tsx"), 'import React from "react";export function LazyMarkdownBody({children}){return <p>{children}</p>}export function DiffView(){return null}export function AutomationCard(){return null}');
    await writeFile(path.join(directory, "entry.tsx"), `import React from 'react';import{createRoot}from'react-dom/client';import{I18nProvider}from'@/hooks/useI18n';import{useAgentSession}from'@/hooks/useAgentSession';import{ChatHistory}from'@/components/ChatHistory';import{ChatWindow}from'@/components/ChatWindow';import{savePendingPrompt,readPendingPrompts}from'@/lib/prompt-recovery';import{CommandExecutionCard,CommandExecutionDialog}from'@/components/CommandExecutionView';
const session={id:'one',cwd:'C:/workspace/project',path:'C:/workspace/one.jsonl',created:new Date(),modified:new Date(),firstMessage:'正常消息',messageCount:2};
const execution={id:"command",toolName:"bash",command:"echo COMMAND_PROOF",output:"OUTPUT_PROOF",status:"failed",isStreaming:false,exitCode:1};
function CommandDemo(){const [opened,setOpened]=React.useState(false);return <aside data-testid="commands"><CommandExecutionCard data={execution} onOpen={()=>setOpened(true)}/>{opened&&<CommandExecutionDialog data={execution} onClose={()=>setOpened(false)}/>}</aside>}
function App(){const state=useAgentSession({session,onAgentEnd:()=>{}});const history=React.useRef(null);const [busy,setBusy]=React.useState(false);window.setBusy=setBusy;window.readPending=()=>readPendingPrompts('one');return <div ref={state.scrollContainerRef} style={{height:550,overflow:'auto'}}><ChatHistory messages={state.messages} entryIds={state.entryIds} busy={busy} streaming={false} isNew={false} forkingEntryId={state.forkingEntryId} highlightedEntryId={null} lastUserMsgRef={state.lastUserMsgRef} pendingScrollToUserRef={state.pendingScrollToUserRef} scrollContainer={state.scrollContainerRef} handleRef={history} onBranch={state.handleBranch} onDeleteMessage={state.handleDeleteMessage} deleteDisabled={busy||state.deletingMessage}/></div>}
function FullChat(){return <div style={{height:'100dvh'}}><ChatWindow session={session} initialRunning newSessionCwd={null}/></div>}
if(location.search==='?layout'){
  window.EventSource=class{static OPEN=1;static CLOSED=2;readyState=1;constructor(url){if(url.includes('/api/agent/one/events?'))window.chatSource=this;setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:'connected'})}),0)}close(){this.readyState=2}addEventListener(){}removeEventListener(){}};
}
async function start(){localStorage.setItem('pi-locale','zh-CN');if(!sessionStorage.getItem('seeded')){await savePendingPrompt({id:'failed',scope:'one',message:{role:'user',content:'失败消息',timestamp:2},draft:{value:'失败消息原文',files:[{name:'a.txt',text:'attachment',size:10}],images:[]}});sessionStorage.setItem('seeded','1')}createRoot(document.getElementById('root')).render(<I18nProvider>{location.search==='?layout'?<FullChat/>:<><App/><CommandDemo/></>}</I18nProvider>)}void start();`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, plugins: [new webpack.NormalModuleReplacementPlugin(/^\.\.?\/(LazyMarkdownBody|DiffView|AutomationPanel)$/, path.join(directory, "message.tsx"))], module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.module\.css$/, use: path.join(directory, "css-loader.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const styles = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8")) + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + ".relative{position:relative}.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1 1 0%}.h-full{height:100%}.overflow-hidden{overflow:hidden}.overflow-y-auto{overflow-y:auto}.pt-4{padding-top:16px}";
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    const errors = []; page.on("pageerror", error => errors.push(error.stack ?? error.message));
    let rows = [{ id: "user", message: { role: "user", content: "正常消息", clientPromptId: "stored-user", timestamp: 1 } }, { id: "answer", message: { role: "assistant", content: [{ type: "text", text: "模型回复" }], timestamp: 3 } }];
    const receipts = ["stored-user"], requests = [], forks = [];
    let failDelete = false, fullLayout = false;
    await page.route("https://delete.test/**", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: readFileSync(path.join(directory, path.basename(url.pathname))) });
      if (!url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: '<html><meta charset="utf-8"><style>'+styles+'</style><div id="root"></div><script src="/bundle.js"></script></html>' });
      if (req.method() === "POST" && req.postDataJSON()?.type === "fork") { forks.push(req.postDataJSON()); return route.fulfill({ json: { success: true, data: { newSessionId: "branch" } } }); }
      if (req.method() === "DELETE") {
        const id = url.pathname.split("/").at(-1); requests.push(id);
        if (failDelete) return route.fulfill({ status: 500, json: { error: "无法写入消息删除结果" } });
        const entries = [{ type: "session", version: 3, id: "one", cwd: "C:/workspace/project", timestamp: "2026-12-05T00:00:00Z" }];
        let parentId = null;
        for (const r of rows) {
          const message = r.message.role === "assistant"
            ? {
              ...r.message,
              content: r.message.content.map(b => b.type === "toolCall" ? { type: "toolCall", id: b.toolCallId, name: b.toolName, arguments: b.input ?? {} } : b),
            }
            : r.message;
          entries.push({ type: "message", id: r.id, parentId, timestamp: "2026-12-05T00:00:00Z", message });
          parentId = r.id;
        }
        const result = deleteSessionMessageEntries(entries, id);
        const removed = new Set(result.deletedIds);
        rows = rows.filter(row => !removed.has(row.id));
        return route.fulfill({ json: { success: true, deletedIds: result.deletedIds } });
      }
      if (url.pathname === "/api/sessions/one/submissions") return route.fulfill({ json: { items: [], total: 0 } });
      if (fullLayout && ["/api/agent/one", "/api/sessions/one/state"].includes(url.pathname)) {
        return route.fulfill({ json: { running: true, state: { runtime: "running", isStreaming: true, isPromptRunning: true } } });
      }
      if (url.pathname.startsWith("/api/sessions/one")) return route.fulfill({ json: { sessionId: "one", filePath: "C:/workspace/one.jsonl", tree: [], leafId: "answer", context: { messages: rows.map(row => row.message), entryIds: rows.map(row => row.id), model: null, thinkingLevel: "off" }, persistedPromptIds: receipts } });
      if (url.pathname === "/api/system-prompt") return route.fulfill({ json: { templates: [], defaultTemplateId: null, selectorVisible: false, maxPromptLength: 100000, maxNameLength: 80 } });
      return route.fulfill({ json: { models: [], commands: [], state: { isStreaming: false, isBashRunning: false } } });
    });
    await page.goto("https://delete.test/");
    const row = text => page.locator(".chat-message-shell").filter({ hasText: text });
    await row("失败消息").waitFor();
    assert.equal(await page.getByRole("button", { name: "从此处新建分支", exact: true }).count(), 2);
    for (const width of [1000, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await row("模型回复").hover();
      const footer = row("模型回复").locator(".message-response-meta");
      const layout = await footer.evaluate(element => {
        const actions = element.querySelector(".message-hover-actions");
        const bounds = element.getBoundingClientRect();
        const actionBounds = actions.getBoundingClientRect();
        const timeBounds = actions.nextElementSibling?.getBoundingClientRect();
        return {
          right: bounds.right,
          actionsRight: actionBounds.right,
          trailingWidth: timeBounds ? timeBounds.width + parseFloat(getComputedStyle(element).columnGap) : 0,
        };
      });
      assert.ok(Math.abs(layout.right - layout.actionsRight - layout.trailingWidth) < 2, `branch actions align to the footer right edge at ${width}px`);
      const branch = await footer.getByRole("button", { name: "从此处新建分支", exact: true }).boundingBox();
      const copy = await footer.getByTitle("复制消息", { exact: true }).boundingBox();
      assert.ok(branch.x >= copy.x + copy.width && Math.abs(branch.y - copy.y) < 2, "branch and copy remain on the same row without overlap");
      assert.ok(layout.right <= width, "message actions stay within narrow viewports");
    }
    await page.setViewportSize({ width: 1000, height: 900 });
    await row("模型回复").hover();
    const branchButton = row("模型回复").getByRole("button", { name: "从此处新建分支", exact: true });
    const [forkResponse] = await Promise.all([
      page.waitForResponse(response => response.url() === "https://delete.test/api/agent/one"
        && response.request().method() === "POST" && response.request().postDataJSON()?.type === "fork"),
      branchButton.click(),
    ]);
    assert.equal(forkResponse.status(), 200);
    await branchButton.and(page.locator(":enabled")).waitFor();
    assert.equal(forks.length, 1);
    assert.equal(forks[0].entryId, "answer");
    assert.equal(forks[0].includeEntry, true);
    await page.locator("body").click({ position: { x: 2, y: 2 } });

    assert.equal(await page.getByRole("button", { name: "删除消息", exact: true }).count(), 3, JSON.stringify({errors,buttons:await page.locator("button").allTextContents()}));
    assert.deepEqual(await page.locator(".chat-message-shell :is(.user-message-text, p)").allTextContents(), ["正常消息", "失败消息", "模型回复"]);
    for (const text of ["正常消息", "模型回复"]) {
      const message = row(text);
      const copy = message.getByTitle("复制消息", {exact:true});
      const remove = message.getByRole("button", { name: "删除消息", exact: true });
      await page.mouse.move(999, 899);
      const effectiveOpacity = locator => locator.evaluate(element => { let opacity=1; for(let node=element;node;node=node.parentElement) opacity*=Number(getComputedStyle(node).opacity); return opacity; });
      await page.waitForTimeout(160);
      assert.equal(await effectiveOpacity(remove), 0);
      await message.hover();
      await page.waitForTimeout(160);
      assert.equal(await effectiveOpacity(remove), 1);
      const a = await copy.boundingBox(), b = await remove.boundingBox();
      assert.ok(b.x >= a.x+a.width && Math.abs(a.y-b.y)<2, "delete follows copy on the same hover row");
    }
    await page.evaluate(() => window.setBusy(true));
    assert.equal(await row("正常消息").getByRole("button", { name: "删除消息", exact: true }).isDisabled(), true);
    await page.evaluate(() => window.setBusy(false));
    await row("失败消息").hover();
    await row("失败消息").getByRole("button", { name: "删除消息", exact: true }).click();
    await row("失败消息").waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.readPending()), []);
    assert.deepEqual(requests, [], "local recovery removal does not mutate another stored message");
    await page.reload();
    await row("正常消息").waitFor();
    assert.equal(await page.getByRole("button", { name: "删除消息", exact: true }).count(), 2);
    failDelete = true;
    await row("正常消息").hover();
    await row("正常消息").getByRole("button", { name: "删除消息", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "无法写入消息删除结果" }).waitFor();
    assert.equal(await row("正常消息").count(), 1);
    failDelete = false;
    await row("正常消息").hover();
    await row("正常消息").getByRole("button", { name: "删除消息", exact: true }).click();
    await row("正常消息").waitFor({ state: "hidden" });
    await row("模型回复").hover();
    await row("模型回复").getByRole("button", { name: "删除消息", exact: true }).click();
    await row("模型回复").waitFor({ state: "hidden" });
    assert.deepEqual(requests, ["user", "user", "answer"]);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.readPending));
    assert.equal(await page.locator(".chat-message-shell").count(), 0);
    const card = page.locator(".command-execution-card");
    const toggle = card.locator(".command-execution-toggle");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await card.locator(".command-preview, .command-error-excerpt, .command-execution-details").count(), 0);
    await toggle.click();
    await card.locator(".command-execution-details").waitFor();
    await card.locator(".command-error-excerpt").waitFor();
    await toggle.click();
    assert.equal(await card.locator(".command-preview, .command-error-excerpt, .command-execution-details").count(), 0);
    await toggle.click();
    await card.locator(".cm-content").waitFor();
    assert.match(await card.locator(".command-source-section pre").textContent(), /COMMAND_PROOF/);
    for (const selector of [".command-execution-details", ".command-source-section pre", ".cm-editor"]) {
      assert.equal(await card.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    }
    assert.ok(await card.evaluate(el => {
      const source = getComputedStyle(el.querySelector(".command-source-section"));
      const output = getComputedStyle(el.querySelector(".command-output-section"));
      return getComputedStyle(el).borderTopWidth === "1px" && source.backgroundColor !== output.backgroundColor
        && getComputedStyle(el.querySelector(".cm-gutters")).backgroundColor !== "rgba(0, 0, 0, 0)";
    }), "standalone command cards also separate source, output and line numbers");
    for (const desktop of [false, true]) {
      await page.evaluate(desktop => { window.piDesktop = desktop ? {} : undefined; }, desktop);
      for (const size of [{width:1000,height:900},{width:390,height:700}]) {
        await page.setViewportSize(size);
        for (const method of ["button", "escape"]) {
          await card.getByRole("button", { name: "放大查看命令与输出", exact: true }).click();
          const dialog = page.getByRole("dialog");
          await dialog.waitFor();
          await dialog.locator(".cm-content").waitFor();
          assert.equal(await dialog.locator(".command-output-expand").count(), 0, "large viewer uses its own resizable output area");
          assert.ok(await dialog.locator(".cm-scroller").evaluate(el => el.clientHeight > 200));
          const bounds = await dialog.boundingBox();
          assert.ok(Math.abs(bounds.x + bounds.width/2 - size.width/2)<2, "dialog is horizontally centered");
          assert.ok(Math.abs(bounds.y + bounds.height/2 - (size.height+(desktop?36:0))/2)<2, "dialog is vertically centered below desktop titlebar");
          if (method === "button") await dialog.getByRole("button", {name:"关闭",exact:true}).click();
          else await page.keyboard.press("Escape");
          await dialog.waitFor({state:"detached"});
        }
      }
    }
    rows = [
      { id: "stopped", message: { role: "assistant", content: [], stopReason: "aborted", errorMessage: "This operation was aborted", timestamp: 4 } },
      { id: "legacy-stopped", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "Error: this operation was abourted", timestamp: 5 } },
      { id: "failed", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 invalid API key", timestamp: 6 } },
    ];
    await page.reload();
    await page.getByRole("alert").filter({ hasText: "错误：401 invalid API key" }).waitFor();
    assert.equal(await page.getByRole("status").filter({ hasText: "已停止生成" }).count(), 2);
    assert.equal(await page.getByText("This operation was aborted", { exact: true }).count(), 0);
    assert.equal(await page.getByRole("alert").filter({ hasText: "已停止生成" }).count(), 0);

    // #653: cancelled send notice renders below the user bubble without overlapping it.
    rows = [
      { id: "cancelled-user", message: { role: "user", content: "立刻取消这条消息", sendError: "已取消，未发送", timestamp: 7 } },
    ];
    await page.reload();
    const cancelledBubble = row("立刻取消这条消息").locator(".message-user-bubble");
    const cancelledAlert = row("立刻取消这条消息").locator(".message-user-send-error");
    await cancelledBubble.waitFor();
    await cancelledAlert.waitFor();
    const bubbleBox = await cancelledBubble.boundingBox();
    const alertBox = await cancelledAlert.boundingBox();
    assert.ok(bubbleBox && alertBox && alertBox.y >= bubbleBox.y + bubbleBox.height, `cancel alert must not overlap user bubble: bubble=${JSON.stringify(bubbleBox)} alert=${JSON.stringify(alertBox)}`);

    // Deleting an assistant reply also removes its collapsed thinking and tool calls.
    rows = [
      { id: "u-turn", message: { role: "user", content: "检查项目结构", timestamp: 10 } },
      {
        id: "a-step",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "先查看目录" },
            { type: "toolCall", toolCallId: "tc-1", toolName: "read", input: { path: "README.md" } },
          ],
          timestamp: 11,
        },
      },
      { id: "tr-1", message: { role: "toolResult", toolCallId: "tc-1", toolName: "read", content: [{ type: "text", text: "readme" }], timestamp: 12 } },
      { id: "a-reply", message: { role: "assistant", content: [{ type: "text", text: "完整回复内容" }], timestamp: 13 } },
    ];
    await page.reload();
    await row("完整回复内容").waitFor();
    assert.equal(await page.locator(".compact-process-group").count(), 1, "collapsed thinking/tool summary renders before deletion");
    await row("完整回复内容").hover();
    await row("完整回复内容").getByRole("button", { name: "删除消息", exact: true }).click();
    await row("完整回复内容").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".compact-process-group").count(), 0, "collapsed thinking/tool summary disappears with the deleted reply");
    await page.reload();
    await row("检查项目结构").waitFor();
    assert.equal(await page.locator(".compact-process-group").count(), 0, "collapsed process stays gone after reload");
    assert.equal(await row("完整回复内容").count(), 0);

    fullLayout = true;
    for (const [width, repeat] of [[1000, 1], [390, 18], [320, 30]]) {
      const message = "发送失败布局验收" + "这是一条包含多行文本的测试消息。".repeat(repeat);
      rows = [{ id: "layout-user", message: { role: "user", content: message, sendError: repeat === 1 ? "已取消，未发送" : "请求错误" + "长错误".repeat(repeat * 3), timestamp: 7 } }];
      await page.setViewportSize({ width, height: 760 });
      await page.goto("https://delete.test/?layout");
      const alert = row("发送失败布局验收").locator(".message-user-send-error");
      await alert.waitFor().catch(async error => {
        throw new Error(`Chat window at ${width}px did not render the send error: ${JSON.stringify({ errors, text: (await page.locator("body").innerText()).slice(0, 600) })}`, { cause: error });
      });
      await page.waitForFunction(() => typeof window.chatSource?.onmessage === "function");
      await page.evaluate(length => window.chatSource.onmessage({ data: JSON.stringify({ type: "extension_error", error: "发送通知" + "重复状态".repeat(length) }) }), repeat);
      await page.locator(".notice-shelf-item").waitFor();
      const layout = await alert.evaluate(element => {
        const bubble = element.closest(".chat-message-shell").querySelector(".message-user-bubble");
        const shelf = document.querySelector(".notice-shelf");
        const item = shelf.querySelector(".notice-shelf-item");
        const scroll = document.getElementById("chat-scroll-container");
        const rect = node => node.getBoundingClientRect().toJSON();
        return { bubble: rect(bubble), alert: rect(element), shelf: rect(shelf), item: rect(item), scroll: rect(scroll), inComposer: !!shelf.closest("[data-chat-composer-area]"), documentWidth: document.documentElement.scrollWidth };
      });
      assert.ok(layout.alert.top >= layout.bubble.bottom, JSON.stringify(layout));
      assert.ok(layout.alert.left >= 0 && layout.alert.right <= width + 1 && layout.documentWidth <= width, JSON.stringify(layout));
      assert.ok(layout.inComposer && layout.shelf.top >= layout.scroll.bottom && layout.item.left >= 0 && layout.item.right <= width + 1, JSON.stringify(layout));
      assert.equal(await page.locator("[data-chat-tail-spacer]").count(), 0, "the main chat mounts no tail spacer during a live run");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(directory).startsWith("piora-message-delete-ui-"));
    await rm(directory, { recursive: true, force: true });
  }
});
