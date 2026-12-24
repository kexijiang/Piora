import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("running process disclosures keep their reading anchor through virtual row changes", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-process-disclosure-"));
  let browser, stopped = false;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useRef} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {ChatHistory} from "@/components/ChatHistory";
import {useAgentSession} from "@/hooks/useAgentSession";
import {CHAT_DISCLOSURE_SETTLE_EVENT} from "@/lib/chat-scroll";
const saved=[],ids=[];
for(let i=0;i<30;i++) {
  saved.push({role:"user",content:"历史问题 "+i,timestamp:1000+i*100},
    {role:"assistant",content:[{type:"text",text:("已完成的历史回复 "+i+"\\n\\n").repeat(5)}],timestamp:1050+i*100});
  ids.push("old-user-"+i,"old-answer-"+i);
}
saved.push({role:"user",content:"当前正在运行的任务",timestamp:10000});ids.push("current-user");
for(let i=0;i<45;i++) {
  saved.push({role:"assistant",content:[{type:"thinking",thinking:("处理步骤 "+i+"：检查运行情况。\\n\\n").repeat(12)},
    {type:"toolCall",toolCallId:"read-"+i,toolName:"read",input:{path:"source-"+i+".ts"}}],timestamp:11000+i*100},
    {role:"toolResult",toolCallId:"read-"+i,content:[{type:"text",text:"source line"}],timestamp:11050+i*100});
  ids.push("process-"+i,"result-"+i);
}
window.saved=saved;window.ids=ids;window.sources=[];
window.EventSource=class{static OPEN=1;static CLOSED=2;readyState=1;constructor(url){this.url=location.origin+url;window.sources.push(this);setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:"connected"})}),0)}close(){this.readyState=2}};
let revision=0;
window.advance=()=>{revision++;window.sources.filter(s=>s.readyState===1&&s.url.includes("transport=delta")).forEach(s=>s.onmessage?.({data:JSON.stringify({type:"message_update",message:{role:"assistant",content:[{type:"thinking",thinking:"LIVE_PROCESS_CONTENT "+revision}],timestamp:20000}})}))};
const session={id:"fixture",cwd:"C:/fixture",name:"Fixture",modified:"one"};
function App(){
  const state=useAgentSession({session,newSessionCwd:null}),history=useRef(null);
  window.state=state;
  window.disclosureSettleEvent=CHAT_DISCLOSURE_SETTLE_EVENT;
  window.reveal=()=>{state.pauseHistoryFollow();history.current.revealEntry("current-user")};
  window.resume=()=>state.handleScrollToBottom();
  return <main><button style={{position:"fixed",top:8,right:8}} onClick={()=>void state.handleAbort()}>停止任务</button><div id="chat-scroll-container" className="overflow-y-auto" ref={state.scrollContainerRef}><div>{!state.loading&&<ChatHistory
    messages={state.messages} entryIds={state.entryIds} compactProcess streamingMessage={state.streamState.streamingMessage}
    busy={state.agentRunning} streaming={state.streamState.isStreaming} interruptionId={state.interruptedRunId} isNew={false} forkingEntryId={null} highlightedEntryId={null} lastUserMsgRef={state.lastUserMsgRef}
    pendingScrollToUserRef={state.pendingScrollToUserRef} scrollContainer={state.scrollContainerRef} handleRef={history} sessionId="fixture" />}
    {state.agentRunning&&<div data-chat-tail-spacer style={{height:800}}/>}</div></div></main>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 800 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://127.0.0.1:38201/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/api/agent/fixture" && route.request().method() === "POST") {
        assert.ok(["abort", "cancel_prompt_submission"].includes(route.request().postDataJSON().type));
        stopped = true;
        return route.fulfill({ json: { success: true, data: null } });
      }
      if (pathname === "/api/sessions/fixture") {
        const context = await page.evaluate(() => ({ messages: window.saved, entryIds: window.ids }));
        if (stopped) {
          context.messages.push({ role: "assistant", content: [], stopReason: "aborted", errorMessage: "Operation aborted", timestamp: Date.now() });
          context.entryIds.push("interrupted-assistant");
        }
        return route.fulfill({ json: { context, leafId: context.entryIds.at(-1), tree: [], info: { id: "fixture", cwd: "C:/fixture" } } });
      }
      if (pathname === "/api/agent/fixture" || pathname === "/api/sessions/fixture/state") return route.fulfill({ json: {
        running: !stopped, state: { runtime: stopped ? "idle" : "running", isStreaming: !stopped, isPromptRunning: !stopped },
      } });
      if (pathname.startsWith("/api/")) return route.fulfill({ json: { items: [], operations: [], commands: [], taskTimings: [], submissions: [], records: [], hasMore: false } });
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}
        body{margin:0;background:var(--bg);color:var(--text)}main{max-width:800px;margin:auto;height:100vh;display:flex;flex-direction:column}
        #chat-scroll-container{overflow:auto;flex:1;min-height:0;padding:24px}
        </style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    await page.goto("http://127.0.0.1:38201/");
    await page.waitForFunction(() => window.state?.agentRunning && !window.state.loading && window.sources.some(s => s.url.includes("transport=delta")), null, { timeout: 10000 })
      .catch(async error => { throw new Error(`${error.message}; ${errors.join("; ")}; ${JSON.stringify(await page.evaluate(() => ({ loading: window.state?.loading, error: window.state?.error, running: window.state?.agentRunning, sources: window.sources?.map(s => s.url), text: document.body.innerText.slice(-800) })))}`); });
    await page.evaluate(() => window.advance());
    await page.evaluate(() => window.reveal());
    const heading = page.locator(".compact-process-toggle");
    await heading.waitFor();
    await heading.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const output = path.join(repo, ".verification/process-disclosure-20261111");
    await mkdir(output, { recursive: true });
    const cycles = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      for (const expanded of [false, true]) {
        if (expanded) {
          await page.evaluate(() => window.resume());
          await page.waitForFunction(() => window.state.liveOutputFollowPaused === false);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
        await page.evaluate(() => {
          const heading = document.querySelector(".compact-process-toggle");
          const scroller = document.querySelector("#chat-scroll-container");
          window.probe = { top: 0, frames: [], removedHeading: false };
          const observer = new MutationObserver(() => { if (!heading.isConnected) window.probe.removedHeading = true; });
          observer.observe(scroller, { childList: true, subtree: true });
          window.stopProbe = () => observer.disconnect();
          scroller.addEventListener(window.disclosureSettleEvent, () => {
            const spacer = scroller.querySelector("[data-chat-tail-spacer]");
            window.probe.pausedAtSettle = window.state.liveOutputFollowPaused;
            window.probe.bottomGap = scroller.scrollHeight - spacer.offsetHeight - scroller.clientHeight - scroller.scrollTop;
          }, { capture: true, once: true });
          const sample = () => {
            const rect = heading.getBoundingClientRect(), viewport = scroller.getBoundingClientRect();
            window.probe.frames.push({ top: rect.top, scrollTop: scroller.scrollTop, connected: heading.isConnected,
              visible: [...scroller.querySelectorAll("[data-virtual-key]")].filter(row => {
                const box = row.getBoundingClientRect(); return box.bottom > viewport.top && box.top < viewport.bottom;
              }).map(row => row.dataset.virtualKey) });
            if (window.probe.frames.length < 24) requestAnimationFrame(sample);
          };
          heading.addEventListener("click", () => {
            window.probe.top = heading.getBoundingClientRect().top;
            requestAnimationFrame(sample);
          }, { capture: true, once: true });
        });
        if (cycle === 1) await heading.press("Enter");
        else if (cycle === 2) await heading.press("Space");
        else await heading.click();
        assert.equal(await heading.getAttribute("aria-expanded"), String(expanded));
        const follow = await page.evaluate(() => ({ paused: window.state.liveOutputFollowPaused,
          pausedAtSettle: window.probe.pausedAtSettle, bottomGap: window.probe.bottomGap }));
        assert.equal(follow.pausedAtSettle, true, "manual disclosure pauses live following before settling");
        const shouldResume = !expanded && cycle > 0 && follow.bottomGap <= 48;
        assert.equal(follow.paused, !shouldResume, "only a collapse back at the real bottom resumes previous live following");
        await page.evaluate(() => window.advance());
        await page.waitForFunction(() => window.probe.frames.length === 24);
        const probe = await page.evaluate(() => { window.stopProbe(); return window.probe; });
        cycles.push({ cycle, expanded, ...probe });
        await writeFile(path.join(output, "frames.json"), JSON.stringify(cycles, null, 2));
        assert.deepEqual(errors, []);
        assert.equal(probe.removedHeading, false, "the clicked process heading stays mounted");
        // Collapsing the final turn can legitimately clamp at the new bottom.
        // Reopening has enough space to preserve that settled reading position.
        if (expanded) assert.ok(probe.frames.every(frame => frame.connected && Math.abs(frame.top - probe.top) <= 2),
          `process heading jumped from ${probe.top} to ${Math.min(...probe.frames.map(frame => frame.top))}…${Math.max(...probe.frames.map(frame => frame.top))}; see frames.json`);
        assert.ok(probe.frames.every(frame => frame.visible.length > 0), "the conversation never paints an empty virtual window");
      }
    }
    assert.equal(await page.evaluate(() => window.state.agentRunning && window.state.streamState.streamingMessage?.content.some(block => block.thinking?.startsWith("LIVE_PROCESS_CONTENT"))), true,
      "streaming continues while details are inspected");
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(output, "running-expanded.png") });
    await page.evaluate(() => window.resume());
    await page.waitForFunction(() => {
      const scroller = document.querySelector("#chat-scroll-container"), spacer = scroller.querySelector("[data-chat-tail-spacer]");
      return !window.state.liveOutputFollowPaused && Math.abs(scroller.scrollHeight - spacer.offsetHeight - scroller.clientHeight - scroller.scrollTop) <= 2;
    });
    await page.evaluate(() => window.advance());
    await page.waitForFunction(() => {
      const scroller = document.querySelector("#chat-scroll-container"), spacer = scroller.querySelector("[data-chat-tail-spacer]");
      return Math.abs(scroller.scrollHeight - spacer.offsetHeight - scroller.clientHeight - scroller.scrollTop) <= 2;
    });
    await page.evaluate(() => window.reveal());
    await heading.scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "停止任务", exact: true }).click();
    await page.waitForFunction(() => !window.state.agentRunning && !window.state.streamState.isStreaming);
    assert.equal(await heading.getAttribute("aria-expanded"), "true", "stopping preserves the expanded process before and after history hydration");
    await page.waitForTimeout(200);
    assert.equal(await heading.getAttribute("aria-expanded"), "true");
    await page.reload();
    await page.waitForFunction(() => window.state && !window.state.loading);
    await page.evaluate(() => window.reveal());
    assert.equal(await heading.getAttribute("aria-expanded"), "true", "saved interrupted history defaults to expanded");
    stopped = false;
    await page.reload();
    await page.waitForFunction(() => window.state?.agentRunning && !window.state.loading);
    await page.evaluate(() => window.reveal());
    await heading.click();
    assert.equal(await heading.getAttribute("aria-expanded"), "false");
    await page.getByRole("button", { name: "停止任务", exact: true }).click();
    await page.waitForFunction(() => !window.state.agentRunning && !window.state.streamState.isStreaming);
    await page.waitForTimeout(200);
    assert.equal(await heading.getAttribute("aria-expanded"), "false", "stopping also preserves an earlier manual collapse");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-process-disclosure-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("expanding a running command inside an active process keeps the outer chat viewport completely still", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-command-disclosure-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useRef} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {ChatHistory} from "@/components/ChatHistory";
import {ChatTailSpacer} from "@/components/ChatTailSpacer";
import {useAgentSession} from "@/hooks/useAgentSession";
const saved=[],ids=[];
for(let i=0;i<16;i++) {
  saved.push({role:"user",content:"历史问题 "+i,timestamp:1000+i*100},
    {role:"assistant",content:[{type:"text",text:("已完成的历史回复 "+i+"\\n\\n").repeat(6)}],timestamp:1050+i*100});
  ids.push("old-user-"+i,"old-answer-"+i);
}
saved.push({role:"user",content:"运行构建脚本",timestamp:10000});ids.push("current-user");
saved.push({role:"assistant",content:[
  {type:"toolCall",toolCallId:"cmd-done",toolName:"bash",input:{command:"echo prepared"}},
  {type:"toolCall",toolCallId:"cmd-live",toolName:"bash",input:{command:"npm run test --verbose",description:"检查构建脚本的测试结果"}},
],timestamp:10100});ids.push("current-assistant");
saved.push({role:"toolResult",toolCallId:"cmd-done",isStreaming:false,content:[{type:"text",text:Array.from({length:30},(_,i)=>"done line "+i).join("\\n")}],details:{exitCode:0},timestamp:10200});ids.push("result-done");
saved.push({role:"toolResult",toolCallId:"cmd-live",isStreaming:true,content:[{type:"text",text:Array.from({length:35},(_,i)=>"live line "+i).join("\\n")}],timestamp:10300});ids.push("result-live");
window.saved=saved;window.ids=ids;window.sources=[];
window.EventSource=class{static OPEN=1;static CLOSED=2;readyState=1;constructor(url){this.url=location.origin+url;window.sources.push(this);setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:"connected"})}),0)}close(){this.readyState=2}};
let liveLines=35;
window.appendCommandOutput=()=>{
  liveLines+=6;
  const text=Array.from({length:liveLines},(_,i)=>"live line "+i).join("\\n");
  window.sources.filter(s=>s.readyState===1&&s.url.includes("transport=delta")).forEach(s=>s.onmessage?.({data:JSON.stringify({
    type:"tool_execution_update",toolCallId:"cmd-live",toolName:"bash",
    partialResult:{content:[{type:"text",text}]},
  })}));
};
const session={id:"fixture-cmd",cwd:"C:/fixture",name:"FixtureCmd",modified:"one"};
function App(){
  const state=useAgentSession({session,newSessionCwd:null}),history=useRef(null);
  window.state=state;
  return <main><div id="chat-scroll-container" className="overflow-y-auto" ref={state.scrollContainerRef}>
    <div data-chat-content="" style={{display:"flow-root"}}>{!state.loading&&<ChatHistory
      messages={state.messages} entryIds={state.entryIds} compactProcess streamingMessage={state.streamState.streamingMessage}
      busy={state.agentRunning} streaming={state.streamState.isStreaming} interruptionId={state.interruptedRunId} isNew={false} forkingEntryId={null} highlightedEntryId={null} lastUserMsgRef={state.lastUserMsgRef}
      pendingScrollToUserRef={state.pendingScrollToUserRef} scrollContainer={state.scrollContainerRef} handleRef={history} sessionId="fixture-cmd" />}</div>
    {state.agentRunning&&<ChatTailSpacer scrollContainer={state.scrollContainerRef} lastUserMsgRef={state.lastUserMsgRef}
      pinnedScrollTopRef={state.liveTailPinnedScrollTopRef} pendingScrollToUserRef={state.pendingScrollToUserRef}
      syncKey={state.messages.length} onSpacerReady={state.retryPendingScrollToUser}/>}
  </div></main>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1000, height: 640 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://127.0.0.1:38202/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/api/sessions/fixture-cmd") {
        const context = await page.evaluate(() => ({ messages: window.saved, entryIds: window.ids }));
        return route.fulfill({ json: { context, leafId: context.entryIds.at(-1), tree: [], info: { id: "fixture-cmd", cwd: "C:/fixture" } } });
      }
      if (pathname === "/api/agent/fixture-cmd" || pathname === "/api/sessions/fixture-cmd/state") {
        return route.fulfill({ json: { running: true, state: { runtime: "running", isStreaming: true, isPromptRunning: true } } });
      }
      if (pathname.startsWith("/api/")) return route.fulfill({ json: { items: [], operations: [], commands: [], taskTimings: [], submissions: [], records: [], hasMore: false } });
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}
        body{margin:0;background:var(--bg);color:var(--text)}main{max-width:800px;margin:auto;height:100vh;display:flex;flex-direction:column}
        #chat-scroll-container{overflow-y:auto;flex:1;min-height:0;padding:24px}
        </style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    await page.goto("http://127.0.0.1:38202/");
    const commandToggle = page.locator(".command-execution-toggle").filter({ hasText: "npm run test --verbose" });
    await commandToggle.waitFor();
    const commandTitle = commandToggle.locator(".chat-disclosure-label");
    assert.equal(await commandTitle.innerText(), "检查构建脚本的测试结果");
    // The lazy Markdown fallback is taller than the rendered history paragraphs.
    // Let the historical rows finish rendering before measuring the disclosure.
    await page.waitForFunction(() => {
      const scroller = document.querySelector("#chat-scroll-container");
      const history = [...scroller.querySelectorAll(".markdown-assistant-message")];
      return scroller.scrollTop > 500 && history.length > 0 && history.every(message => message.querySelector("p"))
        && window.sources?.some(s => s.url.includes("transport=delta"));
    });
    await commandToggle.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const before = await commandToggle.evaluate(button => {
      const scroller = document.querySelector("#chat-scroll-container");
      const card = button.closest(".command-execution-card");
      const label = button.querySelector(".chat-disclosure-label");
      const action = card.querySelector(".chat-disclosure-actions button");
      const user = document.querySelector('[data-chat-entry-id="current-user"]');
      window.__cmdFrames = [];
      window.__cmdStop = false;
      const readFrame = () => {
        const buttonRect = button.getBoundingClientRect();
        const labelRect = label.getBoundingClientRect();
        const actionRect = action.getBoundingClientRect();
        const logFrame = card.querySelector(".command-log-frame");
        return {
          scrollTop: scroller.scrollTop,
          cardTop: card.getBoundingClientRect().top,
          userTop: user.getBoundingClientRect().top,
          buttonLeft: buttonRect.left,
          buttonWidth: buttonRect.width,
          buttonTransform: getComputedStyle(button).transform,
          labelTop: labelRect.top,
          labelLeft: labelRect.left,
          actionTop: actionRect.top,
          actionRight: actionRect.right,
          expanded: card.classList.contains("is-expanded"),
          logFrameHeight: logFrame ? logFrame.getBoundingClientRect().height : 0,
        };
      };
      const sample = () => {
        window.__cmdFrames.push(readFrame());
        if (!window.__cmdStop) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      return readFrame();
    });

    // Pressing down must not shrink or shift the command trigger (:active jitter).
    const box = await commandToggle.boundingBox();
    assert.ok(box, "command toggle must have a visible bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(40);
    const pressed = await commandToggle.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, transform: getComputedStyle(button).transform };
    });
    assert.equal(pressed.transform, "none", `active command toggle must not transform: ${JSON.stringify(pressed)}`);
    assert.ok(Math.abs(pressed.left - before.buttonLeft) <= 0.5 && Math.abs(pressed.width - before.buttonWidth) <= 0.5,
      `active command toggle shifted horizontally: before=${JSON.stringify(before)} pressed=${JSON.stringify(pressed)}`);
    await page.mouse.up();
    await page.locator(".command-execution-card.is-expanded .cm-scroller").waitFor();
    await page.waitForFunction(() => {
      const cm = document.querySelector(".command-execution-card.is-expanded .cm-scroller");
      return Boolean(cm && cm.scrollHeight > cm.clientHeight + 40 && cm.scrollHeight - cm.clientHeight - cm.scrollTop <= 8);
    });
    await page.evaluate(() => window.appendCommandOutput());
    await page.waitForFunction(() => document.querySelector(".command-execution-card.is-expanded .cm-content")?.textContent?.includes("live line 40"));
    await page.waitForFunction(() => {
      const cm = document.querySelector(".command-execution-card.is-expanded .cm-scroller");
      return Boolean(cm && cm.scrollHeight - cm.clientHeight - cm.scrollTop <= 8);
    });
    await page.waitForTimeout(120);
    const frames = await page.evaluate(() => { window.__cmdStop = true; return window.__cmdFrames; });
    assert.ok(frames.length >= 5, "must sample frames across command expansion and live output");
    const expandedFrames = frames.filter(frame => frame.expanded);
    assert.ok(expandedFrames.length >= 3, "must sample frames after command expansion");
    assert.ok(expandedFrames[0].logFrameHeight >= 150,
      `first expanded frame must already include mounted CodeMirror log height instead of popping from 40px: ${JSON.stringify(expandedFrames[0])}`);
    for (const frame of frames) {
      assert.equal(frame.buttonTransform, "none", `command toggle transformed during click/expand: ${JSON.stringify(frame)}`);
      assert.ok(Math.abs(frame.scrollTop - before.scrollTop) <= 1.5, `outer scrollTop jumped from ${before.scrollTop} to ${frame.scrollTop}`);
      assert.ok(Math.abs(frame.cardTop - before.cardTop) <= 1.5, `command card jumped from ${before.cardTop} to ${frame.cardTop}`);
      assert.ok(Math.abs(frame.userTop - before.userTop) <= 1.5, `preceding message jumped from ${before.userTop} to ${frame.userTop}`);
      assert.ok(Math.abs(frame.labelTop - before.labelTop) <= 1, `command header label shifted vertically from ${before.labelTop} to ${frame.labelTop}`);
      assert.ok(Math.abs(frame.labelLeft - before.labelLeft) <= 1, `command header label shifted horizontally from ${before.labelLeft} to ${frame.labelLeft}`);
      assert.ok(Math.abs(frame.actionTop - before.actionTop) <= 1, `command header actions shifted vertically from ${before.actionTop} to ${frame.actionTop}`);
      assert.ok(Math.abs(frame.actionRight - before.actionRight) <= 1, `command header actions shifted horizontally from ${before.actionRight} to ${frame.actionRight}`);
    }

    // Explicitly inspecting a log from the preview should reveal the command by just enough.
    await commandToggle.click();
    const processToggle = page.locator(".compact-process-toggle");
    await processToggle.click();
    const inspect = page.locator(".compact-process-preview .compact-command-expand").first();
    await inspect.waitFor();
    const liveStep = page.locator(".compact-process-step").filter({ has: page.getByTitle("npm run test --verbose", { exact: true }) });
    assert.equal(await liveStep.locator(".compact-process-step-label").innerText(), "检查构建脚本的测试结果");
    assert.doesNotMatch(await liveStep.innerText(), /npm run test --verbose/);
    // Scroll as a reader before clicking the bottom control. Playwright's implicit
    // scrollIntoView can be undone by the previous collapse's virtual anchor.
    await page.locator("#chat-scroll-container").hover({ position: { x: 20, y: 400 } });
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => {
      const scroller = document.getElementById("chat-scroll-container");
      const spacer = scroller.querySelector("[data-chat-tail-spacer]");
      const button = scroller.querySelector(".compact-process-preview .compact-command-expand");
      if (!spacer || !button) return false;
      const atBottom = Math.abs(scroller.scrollHeight - spacer.offsetHeight - scroller.clientHeight - scroller.scrollTop) <= 2;
      const paddingBottom = parseFloat(getComputedStyle(scroller).paddingBottom);
      const viewport = scroller.getBoundingClientRect();
      const trigger = button.getBoundingClientRect();
      return atBottom && trigger.top >= viewport.top && trigger.bottom <= viewport.bottom - paddingBottom + 1;
    });
    await inspect.evaluate(button => {
      button.addEventListener("click", () => {
        const scroller = document.getElementById("chat-scroll-container");
        const heading = scroller.querySelector(".compact-process-toggle");
        window.__previewBefore = {
          top: heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      }, { capture: true, once: true });
    });
    await inspect.click();
    assert.ok(await page.evaluate(() => window.__previewBefore), "the compact preview button receives the click");
    assert.equal(await processToggle.getAttribute("aria-expanded"), "true");
    await page.locator('[data-command-id="cmd-live"].is-expanded .cm-scroller').waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const preview = await processToggle.evaluate(element => {
      const scroller = document.getElementById("chat-scroll-container");
      const viewport = scroller.getBoundingClientRect();
      const command = scroller.querySelector('[data-command-id="cmd-live"]').getBoundingClientRect();
      const heading = element.getBoundingClientRect();
      return {
        before: window.__previewBefore,
        top: heading.top - viewport.top,
        scrollTop: scroller.scrollTop,
        viewportHeight: viewport.height,
        commandExtent: command.bottom - heading.top,
        bottomOverflow: command.bottom - viewport.bottom,
        paused: window.state.liveOutputFollowPaused,
      };
    });
    assert.equal(preview.paused, true, "expanding from the compact preview must pause live follow");
    const expectedLift = preview.before.top + preview.commandExtent - preview.viewportHeight;
    assert.ok(expectedLift > 2 && expectedLift < preview.before.top, "the command must need a partial viewport lift");
    assert.ok(Math.abs(preview.before.top - preview.top - expectedLift) <= 2, JSON.stringify(preview));
    assert.ok(Math.abs(preview.scrollTop - preview.before.scrollTop - expectedLift) <= 2, JSON.stringify(preview));
    assert.ok(preview.top >= -1 && Math.abs(preview.bottomOverflow) <= 2, JSON.stringify(preview));
    await page.reload();
    assert.equal(await commandTitle.innerText(), "检查构建脚本的测试结果", "restored session content keeps the command intent");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-command-disclosure-"));
    await rm(directory, { recursive: true, force: true });
  }
});
