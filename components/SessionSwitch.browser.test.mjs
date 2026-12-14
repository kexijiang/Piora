import assert from "node:assert/strict";
import { listenForBrowser } from "../lib/http/browser-listener.mjs";
import test from "node:test";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import ts from "typescript";

const require=createRequire(import.meta.url),repo=path.resolve(import.meta.dirname,"..");
const {webpack}=require("next/dist/compiled/webpack/webpack.js");
const shell=ts.createSourceFile("AppShell.tsx",await readFile(path.join(repo,"components/AppShell.tsx"),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let selection;
function collect(node){if(ts.isVariableDeclaration(node)&&node.name.getText(shell)==="handleSelectSession")selection=node.initializer.arguments[0].getText(shell);ts.forEachChild(node,collect);}collect(shell);
assert.ok(selection);

test("session selection and drafting stay responsive with slow history, running tasks and long Markdown",{timeout:180000},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),"piora-session-switch-"));let browser, server;
  const gates=new Map(),requests=[];
  const recentIds = ["a", "b", "c", ...Array.from({ length: 7 }, (_, index) => `recent-${index + 4}`)];
  let checkpoint = "compile client";
  let broken=true, backgroundReply="b", backgroundCompleted=false, backgroundRun=1;
  const longReply = [
    "# Start of the long reply",
    ...Array.from({ length: 2100 }, (_, index) =>
      `## Section ${index + 1}\n\n- **An important value** with a [reference][destination].\n- A second item with \`inline code\` and enough text to produce a structured long reply.`),
    "<mark>Preserved highlight</mark> and $x^2$.",
    "Character entity &copy; and a note[^reply].",
    "The complete long reply ends here.",
    "[destination]: https://example.com/reference",
    "[^reply]: Full note text.",
  ].join("\n\n");
  try{
    await writeFile(path.join(root,"loader.cjs"),`const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root,"css.cjs"),'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    await writeFile(path.join(root,"entry.tsx"),`
import{useRef,useState}from"react";import{createRoot}from"react-dom/client";
import{ChatWindow}from"@/components/ChatWindow";import{I18nProvider}from"@/hooks/useI18n";import{useRunningTaskSnapshots}from"@/hooks/useTaskStatus";
import{peekSessionHistory}from"@/lib/session-prefetch";
const noop=()=>{},sessions=Object.fromEntries(${JSON.stringify([...recentIds, "broken", "long", "background"])}.map(id=>[id,{id,path:"",cwd:"C:/"+id,created:"",modified:"sidebar-"+id,messageCount:2,firstMessage:id,name:"Chat "+id}]));
window.cachedHistory = id => peekSessionHistory(sessions[id]);
window.sources=[];window.EventSource=class{static OPEN=1;static CLOSED=2;readyState=1;constructor(url){this.url=location.origin+url;window.sources.push(this);setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:"connected"})}),0)}close(){this.readyState=2}};
const replySource = (id = "b") => window.sources.findLast(source => {
  const url = new URL(source.url);
  return source.readyState === 1 && url.pathname === "/api/agent/" + id + "/events" && url.searchParams.get("transport") === "delta";
});
window.replyConnected = id => Boolean(replySource(id)?.onmessage);
window.emitReplyEvent = (event, id) => replySource(id).onmessage({ data: JSON.stringify(event) });
window.stream = (text, id) => window.emitReplyEvent({ type: "message_update", message: { role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() } }, id);
window.taskChanges=[];
function recordTaskControls(value) {
  window.taskChanges.push(value === null ? null : { keys: Object.keys(value), disabled: value.disabled });
}
function App(){const[selectedSession,setSelectedSession]=useState(sessions.a),[sessionKey,setSessionKey]=useState(0),[focused,setFocusedEntryId]=useState(null);
  const runningTasks = useRunningTaskSnapshots();
  const isRunning = id => id === "b" || runningTasks.some(task => task.id === id && task.runtime === "running");
  const selectedSessionIdRef=useRef(null);selectedSessionIdRef.current=selectedSession.id;
  const workspaceNavigationVersionRef=useRef(0),suppressCwdBumpRef=useRef(false),chatInputRef=useRef(null);
  const isMobile=false,setSettingsDialogOpen=noop,setHistoryDialogOpen=noop,setHistoryLocation=noop,setSelectedRoom=noop,setLauncherRequest=noop,setActiveTopPanel=noop,setNewSessionCwd=noop,setNewSessionInitialModel=noop,setNewSessionInitialPrompt=noop,setSystemPrompt=noop,setInitialSessionRestored=noop,setSidebarOpen=noop;
  const replaceUrlWithoutNextNavigation=url=>history.replaceState(null,"",url);
  const select=${selection};
  return <><nav>{Object.keys(sessions).map(id=><button key={id} data-target={id} data-running={isRunning(id)} onClick={()=>void select(sessions[id])}>Chat {id}</button>)}</nav>
    <h1>Chat {selectedSession.id}</h1><div id="view">
      <ChatWindow key={sessionKey} session={selectedSession} initialRunning={isRunning(selectedSession.id)} newSessionCwd={null} focusEntryId={focused} chatInputRef={chatInputRef} onTaskControlsChange={recordTaskControls}/>
    </div></>;
}createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
    const compiler=webpack({
      mode:"development",target:"web",devtool:false,entry:path.join(root,"entry.tsx"),
      output:{path:root,filename:"bundle.js",publicPath:"/"},
      resolve:{
        extensions:[".tsx",".ts",".js"],modules:[path.join(repo,"node_modules"),"node_modules"],
        alias:{
          "@":repo,
          "decode-named-character-reference$":require.resolve("decode-named-character-reference"),
          "hast-util-from-html-isomorphic$":require.resolve("hast-util-from-html-isomorphic"),
        },
      },
      module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(root,"loader.cjs")},{test:/\.css$/,use:path.join(root,"css.cjs")}]},
    });
    await new Promise((resolve,reject)=>compiler.run((error,stats)=>compiler.close(()=>error||stats.hasErrors()?reject(error||Error(stats.toString({all:false,errors:true}))):resolve())));
    const css=(await readFile(path.join(repo,"node_modules/tailwindcss/preflight.css"),"utf8"))+(await readFile(path.join(repo,"app/globals.css"),"utf8")).replace(/^@import.*$/gm,"");
    // Worker module chunks are fetched independently of page-level routing.
    server = createServer(async (request, response) => {
      if (request.url === "/") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(`<!doctype html><meta charset="utf-8"><style>${css}
          body{margin:0;background:var(--bg);color:var(--text)}nav{display:flex;gap:12px;padding:12px}h1{margin:0;padding:8px;font-size:16px}#view{height:calc(100vh - 110px);width:900px;margin:auto}#view>.flex{height:100%}
          .flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1}.h-full{height:100%}.relative{position:relative}.absolute{position:absolute}.overflow-hidden{overflow:hidden}.overflow-y-auto{overflow-y:auto}.pt-4{padding-top:16px}
          </style><div id="root"></div><script src="/bundle.js"></script>`);
        return;
      }
      try {
        const asset = new URL(request.url, "http://127.0.0.1").pathname;
        if (!asset.endsWith(".js")) throw new Error("Unknown test asset");
        const body = await readFile(path.join(root, path.basename(asset)));
        response.setHeader("Content-Type", "text/javascript");
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await listenForBrowser(server, "127.0.0.1");
    const origin = "http://127.0.0.1:" + server.address().port;
    browser=await chromium.launch({channel:process.platform==="win32"?"msedge":"chromium",headless:true});
    const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];
    page.on("pageerror",error=>errors.push(error.stack||error.message));
    await page.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN");
      window.markdownStarted = 0;
      window.markdownFinished = 0;
      window.markdownWorkerErrors = [];
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        terminated = false;
        constructor(url, options) {
          super(url, options);
          if (options?.name === "piora-markdown") {
            window.markdownStarted++;
            this.addEventListener("message", event => {
              if (event.data.chunks) window.markdownFinished++;
              if (event.data.error) window.markdownWorkerErrors.push("Markdown parse failed");
            });
            this.addEventListener("error", event => {
              if (!this.terminated) window.markdownWorkerErrors.push(event.message || String(url));
            });
          }
        }
        terminate() {
          this.terminated = true;
          super.terminate();
        }
      };
    });
    const runtime = id => {
      const running = id === "b" || (id === "background" && !backgroundCompleted);
      return {
        running: id === "a" || running,
        state: {
          runtime: running ? "running" : "idle",
          isStreaming: running,
          isPromptRunning: running,
          ...(id === "a" ? {
            contextUsage: {
              percent: 50, tokens: 6_000, contextWindow: 12_000,
              breakdown: { systemPrompt: 500, projectInstructions: 500, skills: 1_000, toolDefinitions: 1_000, conversationMessages: 3_000, otherRuntime: 0 },
            },
            promptBudget: { fingerprint: "fixture", warnings: [{ kind: "skills_truncated", omittedSkills: 3, truncatedDescriptions: 2 }] },
          } : {}),
        },
      };
    };
    const replies = [];
    await page.route(origin + "/api/**",async route=>{
      const request=route.request(),url=new URL(request.url()),pathname=url.pathname;requests.push(pathname);
      if (pathname === "/api/agent/b" && request.method() === "POST" &&
          request.postDataJSON()?.type === "extension_ui_response") {
        replies.push(request.postDataJSON());
        // An HTTP 200 without the bridge's receipt is ambiguous. Simulate
        // it once, then return the real response shape on a manual retry.
        return route.fulfill({ json: { success: true, data: replies.length === 1 ? {} : { status: "answered" } } });
      }
      if (pathname === "/api/agent/running") return route.fulfill({ json: { runningSessions: backgroundCompleted ? [] : [
        { id: "background", runtime: "running", pendingApproval: false, lastPromptFailed: false },
      ] } });
      const match=pathname.match(/^\/api\/sessions\/(a|b|c|broken|long|background|recent-\d+)$/);
      if(match){
        const id=match[1];
        await gates.get(id)?.promise;
        if(id==="broken"&&broken)return route.fulfill({status:503,json:{error:"fixture offline"}});
        const etag = id === "a" ? '"history-a"' : id === "background" && backgroundCompleted ? `"background-final-${backgroundRun}"` : null;
        if (etag && request.headers()["if-none-match"] === etag) return route.fulfill({ status: 304, headers: { etag } });
        const label = id === "b" ? backgroundReply : id === "background" && backgroundCompleted ? `background_finished_${backgroundRun}` : id;
        const regularReply = Array.from({length:24},(_,i)=>"ANSWER_"+label+" · paragraph "+i).join("\n\n");
        const codeProbe = ["\n\nFont check `inline-size-check`", "```text", "fenced-size-check", "```"].join("\n");
        const reply = id === "long" ? longReply : id === "a" ? regularReply + codeProbe : regularReply;
        const now=Date.now(),messages=[{role:"user",content:"QUESTION_"+id,timestamp:now-5000},{role:"assistant",content:[{type:"thinking",thinking:"THINKING_"+id},{type:"text",text:reply}],timestamp:now-4000}];
        return route.fulfill({headers:etag?{etag,"cache-control":"private, no-cache"}:{},json:{sessionId:id,info:{id,cwd:"C:/"+id,modified:"server-"+id},context:{messages,entryIds:[id+"-user",id+"-assistant"],model:{provider:"fixture",modelId:"fixture-model"},thinkingLevel:"auto"},tree:[],leafId:id+"-assistant",persistedPromptIds:[]}});
      }
      const state=pathname.match(/^\/api\/(?:sessions\/([^/]+)\/state|agent\/([^/]+))$/);
      if(state&&request.method()==="GET"){
        const id=state[1]??state[2];
        await gates.get("state:"+id)?.promise;
        return route.fulfill({json:runtime(id)});
      }
      if (pathname.endsWith("/permissions")) {
        await gates.get("permissions")?.promise;
        return route.fulfill({ json: { mode: "ask", revision: 0 } });
      }
      if(pathname.endsWith("/submissions"))return route.fulfill({json:{items:[],nextOffset:null,taskTimings:[]}});
      if(pathname==="/api/models")return route.fulfill({json:{models:{},modelList:[{id:"fixture-model",provider:"fixture",name:"Fixture model",input:["text","image"]}],defaultModel:{provider:"fixture",modelId:"fixture-model"}}});
      if(pathname==="/api/settings/laboratory")return route.fulfill({json:{planGoalEnabled:false}});
      if(pathname==="/api/system-prompt")return route.fulfill({json:{templates:[],defaultTemplateId:null,selectorVisible:false,maxPromptLength:100000,maxNameLength:80}});
      return route.fulfill({json:{success:true,data:{commands:[],catalog:{revision:"fixture",commands:[]}},files:[],enabled:false,available:false,items:[],commands:[],records:[],operations:[],taskTimings:[],submissions:[],hasMore:false}});
    });
    const hold = id => {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      gates.set(id, { promise, resolve });
    };
    const release = id => { gates.get(id)?.resolve(); gates.delete(id); };
    const select = async id => {
      await page.getByRole("button", { name: "Chat " + id, exact: true }).click();
      await page.locator(`[data-chat-surface][data-session-id="${id}"]`).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("session"), id);
    };
    const composer = page.locator("#view .chat-composer-textarea");
    const loading = page.locator(".session-loading-indicator");
    const lastReply = id => page.getByText(`ANSWER_${id} · paragraph 23`, { exact: true });
    const processToggle = page.locator(".compact-process-toggle");
    page.setDefaultTimeout(22_000);
    checkpoint = "initial history";
    hold("permissions");
    await page.goto(origin);
    await lastReply("a").waitFor();
    assert.equal(await page.evaluate(() => window.taskChanges.at(-1)?.disabled), true, "unresolved permissions keep actions disabled");
    release("permissions");
    await page.waitForFunction(() => window.taskChanges.at(-1)?.disabled === false);
    const aReply = page.locator('[data-chat-entry-id="a-assistant"] .markdown-body');
    await aReply.locator(".markdown-code-action").waitFor({ state: "attached" });
    const codeSizes = await aReply.evaluate(element => {
      document.documentElement.style.setProperty("--chat-font-size", "19px");
      document.documentElement.style.setProperty("--code-font-size", "11px");
      const inline = element.querySelector(".markdown-inline-code");
      const fenced = element.querySelector(".markdown-code-block pre code");
      const sizes = [inline.closest("p"), inline, fenced].map(item => getComputedStyle(item).fontSize);
      document.documentElement.style.removeProperty("--chat-font-size");
      document.documentElement.style.removeProperty("--code-font-size");
      return sizes;
    });
    assert.deepEqual(codeSizes, ["19px", "19px", "19px"], "inline and highlighted code follow the Markdown body font size");
    await page.locator('.context-usage-ring[data-context-used="50.00"]').hover();
    const contextDetails = page.locator('.context-usage-tooltip');
    await contextDetails.getByText("50% 已用", { exact: true }).waitFor();
    await contextDetails.getByText("技能列表", { exact: true }).waitFor();
    assert.equal(await contextDetails.locator('[data-prompt-budget-hint]').count(), 0);
    assert.equal(await contextDetails.getByText(/技能列表过长/).count(), 0);
    await composer.fill("DRAFT_A_PRESERVED");
    await page.evaluate(() => {
      window.switchFrames = [];
      window.switchTimings = [];
      window.sampleSwitch = true;
      let click;
      document.addEventListener("click", event => {
        const id = event.target.closest("button[data-target]")?.dataset.target;
        if (id) click = { id, at: performance.now() };
      }, true);
      const sample = () => {
        const view = document.querySelector("[data-chat-surface]");
        const id = view?.dataset.sessionId;
        if (click?.id === id) {
          window.switchTimings.push({ id, elapsedMs: performance.now() - click.at });
          click = undefined;
        }
        window.switchFrames.push({
          id, composer: Boolean(view?.querySelector("textarea")), loading: Boolean(view?.querySelector(".session-loading-indicator")),
          alert: Boolean(view?.querySelector('[role="alert"]')), rows: view?.querySelectorAll("[data-chat-entry-id]").length,
          readyCompletion: id === "background" && view?.textContent?.includes("ANSWER_background_finished_2 · paragraph 23"),
          at: performance.now(),
          expanded: view?.querySelector(".compact-process-toggle")?.getAttribute("aria-expanded"),
        });
        if (window.sampleSwitch) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    checkpoint = "cancel obsolete history and keep drafts";
    hold("b");
    hold("state:b");
    await select("b");
    await loading.waitFor();
    assert.equal(await lastReply("a").count(), 0, "the previous message leaves on the first selection");
    assert.equal(await composer.inputValue(), "", "drafts are scoped to the target");
    await composer.fill("DRAFT_B_WHILE_LOADING");
    await composer.press("Enter");
    assert.equal(await composer.inputValue(), "DRAFT_B_WHILE_LOADING", "the pending composer accepts editing and defers submission");

    hold("c");
    hold("state:c");
    await select("c");
    await composer.fill("DRAFT_C_WHILE_LOADING");
    await page.evaluate(() => { window.pendingComposer = document.querySelector("#view textarea"); });
    release("b");
    release("state:b");
    await loading.waitFor();
    assert.ok(page.url().endsWith("session=c"));
    assert.equal(await lastReply("b").count(), 0, "late history and state do not change the selected chat");
    release("c");
    await lastReply("c").waitFor();
    assert.ok(gates.has("state:c"), "history is visible before the runtime response");
    assert.equal(await page.evaluate(() => window.pendingComposer === document.querySelector("#view textarea")), true);
    assert.equal(await composer.inputValue(), "DRAFT_C_WHILE_LOADING");
    release("state:c");

    await select("b");
    await lastReply("b").waitFor();
    assert.equal(await processToggle.getAttribute("aria-expanded"), "true", "active process starts expanded");
    const taskChanges = await page.evaluate(() => window.taskChanges);
    assert.equal(taskChanges.at(-1).disabled, true, "a running session disables task actions");
    assert.ok(taskChanges.includes(null), "unmount clears the previous session's availability");
    for (const change of taskChanges.filter(Boolean)) {
      assert.deepEqual(change.keys, ["disabled"], "never carry session callbacks or command history into shell state");
      assert.equal(typeof change.disabled, "boolean");
    }
    assert.equal(await composer.inputValue(), "DRAFT_B_WHILE_LOADING");
    checkpoint = "warm idle session and conditional request";
    const aRequests = requests.filter(url => url === "/api/sessions/a").length;
    await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 60_000; });
    hold("a");
    hold("state:a");
    const aRefresh = page.waitForRequest(request => new URL(request.url()).pathname === "/api/sessions/a");
    const aResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sessions/a");
    await select("a");
    await lastReply("a").waitFor();
    assert.equal(await loading.count(), 0);
    assert.equal((await aRefresh).headers()["if-none-match"], '"history-a"');
    assert.equal(await composer.inputValue(), "DRAFT_A_PRESERVED");
    release("a");
    release("state:a");
    assert.equal((await aResponse).status(), 304);
    assert.equal(requests.filter(url => url === "/api/sessions/a").length, aRequests + 1);

    checkpoint = "warm running session and fresh reply";
    hold("b");
    hold("state:b");
    backgroundReply = "b_updated";
    await select("b");
    await lastReply("b").waitFor();
    assert.equal(await loading.count(), 0);
    assert.equal(await processToggle.getAttribute("aria-expanded"), "true");
    release("b");
    await lastReply("b_updated").waitFor();
    release("state:b");

    checkpoint = "reply updates and extension input preserve the active draft";
    await page.waitForFunction(() => window.replyConnected());
    await composer.fill("original draft");
    await composer.press("Home");
    await page.evaluate(() => window.stream("Reply is still streaming"));
    await page.getByText("Reply is still streaming", { exact: true }).waitFor();
    assert.equal(await composer.evaluate(element => element === document.activeElement), true);
    await page.evaluate(() => window.emitReplyEvent({
      type: "extension_ui_request", id: "extension-text", method: "input", title: "Extension needs a value",
    }));
    const extensionDialog = page.getByRole("dialog").filter({ hasText: "Extension needs a value" });
    await extensionDialog.waitFor();
    assert.deepEqual(await composer.evaluate(element => [element === document.activeElement, element.selectionStart]), [true, 0]);
    await page.keyboard.insertText("continued ");
    assert.equal(await composer.inputValue(), "continued original draft");
    assert.equal(await extensionDialog.getByRole("textbox").inputValue(), "");
    await extensionDialog.getByRole("textbox").fill("deliberate response");
    assert.equal(await extensionDialog.getByRole("textbox").inputValue(), "deliberate response");
    await extensionDialog.getByRole("button", { name: "取消", exact: true }).click();
    await extensionDialog.locator('[role="alert"][data-response-state="unconfirmed"]').waitFor();
    const cancelled = id => ({ type: "extension_ui_response", id, cancelled: true });
    assert.deepEqual(replies, [cancelled("extension-text")]);
    assert.equal(await composer.inputValue(), "continued original draft");
    assert.equal(await extensionDialog.getByRole("textbox").inputValue(), "deliberate response");
    await extensionDialog.getByRole("button", { name: "取消", exact: true }).click();
    await extensionDialog.waitFor({ state: "detached" });
    assert.deepEqual(replies, [cancelled("extension-text"), cancelled("extension-text")]);

    await composer.focus();
    await page.evaluate(() => window.emitReplyEvent({
      type: "extension_ui_request", id: "extension-editor", method: "editor", title: "Extension editor", prefill: "editor content",
    }));
    const editorDialog = page.getByRole("dialog").filter({ hasText: "Extension editor" });
    await editorDialog.waitFor();
    assert.equal(await composer.evaluate(element => element === document.activeElement), true);
    assert.equal(await editorDialog.getByRole("textbox").inputValue(), "editor content");
    await editorDialog.getByRole("button", { name: "取消", exact: true }).click();
    await editorDialog.waitFor({ state: "detached" });
    assert.deepEqual(replies, [cancelled("extension-text"), cancelled("extension-text"), cancelled("extension-editor")]);
    assert.equal(await composer.inputValue(), "continued original draft");

    await composer.focus();
    await page.evaluate(() => window.emitReplyEvent({
      type: "extension_ui_request", id: "extension-terminal", method: "custom", lines: ["Extension terminal ready"],
    }));
    const extensionTerminal = page.getByRole("dialog").filter({ hasText: "Extension terminal ready" });
    await extensionTerminal.waitFor();
    assert.equal(await composer.evaluate(element => element === document.activeElement), true);
    await extensionTerminal.getByText("Extension terminal ready").click();
    assert.equal(await extensionTerminal.getByRole("textbox").evaluate(element => element === document.activeElement), true);
    await page.evaluate(() => window.emitReplyEvent({
      type: "extension_ui_request", id: "extension-terminal", method: "custom", lines: [], closed: true,
    }));
    await extensionTerminal.waitFor({ state: "detached" });

    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "focus-fixture-elsewhere";
      input.setAttribute("aria-label", "Another editor");
      document.querySelector("nav").append(input);
    });
    const otherEditor = page.getByRole("textbox", { name: "Another editor" });
    await otherEditor.fill("typing elsewhere");
    await page.evaluate(() => window.emitReplyEvent({
      type: "extension_ui_request", id: "extension-insertion", method: "set_editor_text", text: "extension insertion",
    }));
    await page.waitForFunction(() => document.querySelector(".chat-composer-textarea").value.includes("extension insertion"));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await otherEditor.evaluate(element => element === document.activeElement), true);
    await page.keyboard.insertText(" continues");
    assert.equal(await otherEditor.inputValue(), "typing elsewhere continues");
    await otherEditor.evaluate(element => element.remove());

    checkpoint = "retry failed history";
    await select("broken");
    await page.getByRole("alert").filter({ hasText: "会话加载失败" }).waitFor();
    assert.equal(await composer.inputValue(), "");
    await composer.fill("RETRY_DRAFT");
    await page.evaluate(() => { window.pendingComposer = document.querySelector("#view textarea"); });
    broken = false;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await lastReply("broken").waitFor();
    assert.equal(await page.evaluate(() => window.pendingComposer === document.querySelector("#view textarea")), true);
    assert.equal(await composer.inputValue(), "RETRY_DRAFT");

    checkpoint = "long Markdown";
    await select("long");
    await page.waitForFunction(() => window.markdownStarted === 1);
    await composer.fill("DRAFT_DURING_LONG_MARKDOWN");
    await select("c");
    assert.equal(await composer.inputValue(), "DRAFT_C_WHILE_LOADING");
    await select("long");
    await page.waitForFunction(() => window.markdownWorkerErrors.length > 0 || (window.markdownFinished > 0 && document.querySelector('[data-session-id="long"] .markdown-body h2')))
      .catch(async error => {
        const diagnostics = await page.evaluate(() => ({
          workers: window.markdownStarted, completed: window.markdownFinished, errors: window.markdownWorkerErrors,
          replyStart: document.querySelector('[data-session-id="long"] .markdown-body')?.textContent?.slice(0, 120),
          headings: document.querySelectorAll('[data-session-id="long"] .markdown-body h2').length,
        }));
        throw new Error(JSON.stringify({ diagnostics, errors }), { cause: error });
      });
    assert.deepEqual(await page.evaluate(() => window.markdownWorkerErrors), []);
    const answer = page.locator('[data-chat-entry-id="long-assistant"] .markdown-body');
    await page.waitForFunction(() => document.querySelector('[data-chat-entry-id="long-assistant"] .footnotes li'));
    assert.equal(await answer.locator("h2").filter({ hasText: /^Section \d+$/ }).count(), 2100);
    assert.equal(await answer.locator("ul > li").count(), 4200);
    assert.equal(await answer.getByText("The complete long reply ends here.", { exact: true }).count(), 1);
    assert.equal(await answer.locator('a[href="https://example.com/reference"]').count(), 2100, "definitions are visible across rendering groups");
    assert.equal(await answer.locator("mark").textContent(), "Preserved highlight");
    assert.equal(await answer.locator(".katex").count(), 1);
    assert.match(await answer.locator("p").filter({ hasText: "Character entity" }).textContent(), /Character entity © and a note/);
    assert.match((await answer.locator("ol > li").textContent()).trim(), /^Full note text\./);
    assert.equal(await composer.inputValue(), "DRAFT_DURING_LONG_MARKDOWN");
    await select("a");
    assert.equal(await composer.inputValue(), "DRAFT_A_PRESERVED");

    checkpoint = "restore streaming session";
    await select("b");
    await page.waitForFunction(() => window.sources.some(source => source.readyState === 1 && source.url.includes("/api/agent/b/events")));
    const streamed = "# Streaming reply\n\n" + "A still-running reply. ".repeat(3100);
    await page.evaluate(text => window.stream(text), streamed);
    const live = page.getByRole("heading", { name: "Streaming reply", exact: true });
    await live.waitFor();
    await composer.press("End");
    await composer.pressSequentially("live-draft");
    await page.evaluate(text => window.stream(text + "\n\nFinal streamed sentence."), streamed);
    await page.getByText("Final streamed sentence.", { exact: true }).waitFor();
    assert.match(await composer.inputValue(), /live-draft/);
    await select("c");
    assert.equal(await composer.inputValue(), "DRAFT_C_WHILE_LOADING");

    checkpoint = "warm ten sessions";
    for (const id of recentIds) {
      await select(id);
      await lastReply(id === "b" ? "b_updated" : id).waitFor();
    }
    checkpoint = "revisit ten sessions with stalled requests";
    for (const id of recentIds) hold(id);
    const firstWarmFrame = await page.evaluate(() => window.switchFrames.length);
    for (const id of recentIds) {
      await select(id);
      await lastReply(id === "b" ? "b_updated" : id).waitFor({ timeout: 3_000 });
      assert.equal(await loading.count(), 0, `${id} stays visible while its history refresh is held`);
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const warmFrames = await page.evaluate(start => window.switchFrames.slice(start), firstWarmFrame);
    const idleStreamPaths = await page.evaluate(ids => window.sources.map(source => new URL(source.url))
      .filter(url => ids.some(id => url.pathname === "/api/agent/" + id + "/events"))
      .map(url => url.pathname + url.search), recentIds.filter(id => id !== "a" && id !== "b"));
    assert.deepEqual(idleStreamPaths, [], "revisiting idle chats must not accumulate per-chat event streams");
    for (const id of recentIds) {
      const frames = warmFrames.filter(frame => frame.id === id);
      assert.ok(frames.length && frames.every(frame => !frame.loading && frame.rows > 0), `blank or loading frame for ${id}`);
      release(id);
    }

    checkpoint = "revisit a session that completed while away";
    await page.locator('[data-target="background"][data-running="true"]').waitFor();
    await select("background");
    await lastReply("background").waitFor();
    await page.waitForFunction(() => window.replyConnected("background"));
    await page.evaluate(() => window.stream("Unfinished background reply", "background"));
    await page.getByText("Unfinished background reply", { exact: true }).waitFor();
    await select("c");
    hold("background");
    backgroundCompleted = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator('[data-target="background"][data-running="false"]').waitFor();
    hold("state:background");
    await select("background");
    assert.equal(await page.getByText("Unfinished background reply", { exact: true }).count(), 0, "a finished run must not show an old live preview");
    assert.equal(await lastReply("background").count(), 0, "a finished run must not paint its obsolete history tail");
    await loading.waitFor();
    release("background");
    await lastReply("background_finished_1").waitFor();
    assert.equal(await loading.count(), 0);
    release("state:background");

    checkpoint = "show the warmed completion on the first frame";
    await select("c");
    backgroundCompleted = false;
    backgroundRun = 2;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator('[data-target="background"][data-running="true"]').waitFor();
    backgroundCompleted = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForFunction(() => window.cachedHistory("background")?.context.messages.some(message =>
      Array.isArray(message.content) && message.content.some(block => block.text?.includes("ANSWER_background_finished_2"))));

    const completedRequestCount = requests.filter(url => url === "/api/sessions/background").length;
    const firstCompletedFrame = await page.evaluate(() => window.switchFrames.length);
    hold("background");
    hold("state:background");
    await select("background");
    await lastReply("background_finished_2").waitFor({ timeout: 3_000 });
    await page.waitForFunction(start => window.switchFrames.slice(start).some(frame => frame.id === "background"), firstCompletedFrame);
    const firstFrame = await page.evaluate(start => window.switchFrames.slice(start).find(frame => frame.id === "background"), firstCompletedFrame);
    assert.equal(firstFrame.readyCompletion, true, "the first selected frame displays the completed reply");
    assert.equal(firstFrame.loading, false);
    const finalReply = lastReply("background_finished_2");
    assert.ok(await finalReply.evaluate(reply => {
      const viewport = reply.closest("#chat-scroll-container").getBoundingClientRect();
      const bounds = reply.getBoundingClientRect();
      return bounds.bottom <= viewport.bottom + 2 && bounds.top >= viewport.top - 2;
    }), "the completed reply is in the viewport at the tail");
    assert.equal(requests.filter(url => url === "/api/sessions/background").length, completedRequestCount, "a warmed completion has no duplicate history fetch");
    release("background");
    release("state:background");

    const evidence = await page.evaluate(() => {
      window.sampleSwitch = false;
      return { frames: window.switchFrames, timings: window.switchTimings, workersCompleted: window.markdownFinished };
    });
    assert.ok(evidence.frames.length > 10);
    assert.ok(evidence.frames.every(frame => frame.composer && (frame.loading || frame.alert || frame.rows > 0)), "every frame has the selected composer's controls and its own history, loading state or error");
    assert.ok(evidence.frames.filter(frame => frame.id === "b" && frame.rows > 0).every(frame => frame.expanded === "true"));
    assert.ok(evidence.timings.length >= 9);
    assert.ok(evidence.timings.every(({ elapsedMs }) => elapsedMs < 500), JSON.stringify(evidence.timings));
    const maxFrameGapMs = Math.max(...evidence.frames.slice(1).map((frame, index) => frame.at - evidence.frames[index].at));
    t.diagnostic(JSON.stringify({ frames: evidence.frames.length, switches: evidence.timings, markdownBytes: Buffer.byteLength(longReply), workersCompleted: evidence.workersCompleted, maxFrameGapMs }));
    assert.deepEqual(errors, []);
    const output = process.env.PIORA_SESSION_SWITCH_REPORT_DIR ?? path.join(repo, ".verification/session-switch");
    await mkdir(output, { recursive: true });
    await writeFile(path.join(output, "frames.json"), JSON.stringify(evidence, null, 2));
  } catch (error) {
    t.diagnostic(JSON.stringify({ checkpoint, recentRequests: requests.slice(-12) }));
    throw error;
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("piora-session-switch-"));
    await rm(root, { recursive: true, force: true });
  }
});
