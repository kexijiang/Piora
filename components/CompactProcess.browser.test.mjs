import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { projectHistoryPayload } from "../lib/read-runtime/history-payload.mjs";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const assistant = content => ({ role: "assistant", provider: "fixture", model: "fixture", content });
const tool = (toolCallId, toolName, input) => ({ type: "toolCall", toolCallId, toolName, input });
const result = (toolCallId, toolName, details) => ({ role: "toolResult", toolCallId, toolName, details, content: [{ type: "text", text: "completed" }] });
const reviewMessages = {
  "review-plan": assistant([tool("plan", "piora_submit_plan", { title: "Projection plan", markdown: "word ".repeat(1_100) + "\n\nPLAN_FULL_BODY" })]),
  "review-plan-result": result("plan", "piora_submit_plan", { workflow: { current: { id: "run-fixture", version: 12 }, padding: "z".repeat(6_000) } }),
  "review-questions": assistant([tool("qa", "piora_request_user_input", {
    questions: [{ id: "q1", question: "Question one " + "Q".repeat(5_000) }, { id: "q2", question: "Second full question" }],
  })]),
  "review-answers": result("qa", "piora_request_user_input", { answers: { q1: ["a".repeat(5_000)], q2: ["FULL_QA_ANSWER"] } }),
  "review-assistant": assistant([
    { type: "text", text: "<!-- " + "start ".repeat(6_000) + " -->\n\nRESTORED_FIRST_SEGMENT" },
    tool("review-write", "write", { path: "review-exact-path.md", content: "fixture" }),
    { type: "thinking", thinking: "retained thinking identity" },
    ...Array.from({ length: 9 }, (_, index) => tool("other-" + index, "read", { path: "file-" + index + ".md" })),
    { type: "text", text: "<!-- " + "end ".repeat(6_000) + " -->\n\nRESTORED_LAST_SEGMENT" },
  ]),
  "review-assistant-result": result("review-write", "write", { path: "review-exact-path.md" }),
};
const reviewIds = Object.keys(reviewMessages);
const projectedReview = reviewIds.map(id => projectHistoryPayload({ id, type: "message", message: reviewMessages[id] }, {
  sessionId: "fixture", revision: "review", deferPayloads: true, deferMedia: true, deferThinking: true,
}).message);

test("chat hides intermediate footers and gaps and opens live logs only on request", { timeout: 180000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-compact-process-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useEffect,useMemo,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {ChatHistory} from "@/components/ChatHistory";
import {TurnFlow} from "@/components/workflow/TurnFlow";
import {ChatMinimap} from "@/components/ChatMinimap";
import {usePagedChatHistory} from "@/hooks/session/usePagedChatHistory";
const makePage=(start,end,older,newer)=>({sessionId:"paged",leafId:"12100",filePath:"fixture.jsonl",tree:[],
  context:{entryIds:Array.from({length:end-start},(_,i)=>String(start+i)),messages:Array.from({length:end-start},(_,i)=>({role:"user",content:"历史问题 "+(start+i),...(start+i===12100?{clientPromptId:"merged"}:{})}))},
  historyPage:{older,newer,contextVersion:"fixed",isTail:!newer,totalVisibleCount:12100}});
function PagedApp(){
  const pinned=location.search.includes("pinned");
  const [seed,setSeed]=useState(()=>pinned?null:makePage(12061,12101,"old",null)), [target,setTarget]=useState(null);
  const scroll=useRef(null), history=useRef(null), last=useRef(null), pending=useRef(false), notices=useRef([]), focus=useRef(null);
  useEffect(()=>{if(pinned) {const timer=setTimeout(()=>setSeed(makePage(12061,12101,"old",null)),200);return ()=>clearTimeout(timer)}},[pinned]);
  const showPending=Boolean(target);
  const baseMessages=useMemo(()=>!seed?notices.current:showPending?
    [...seed.context.messages,{role:"user",content:"OLD_PENDING_COPY",clientPromptId:"merged"},{role:"user",content:"LOCAL_PENDING",clientPromptId:"local"}]:seed.context.messages,[seed,showPending]);
  const baseIds=useMemo(()=>!seed?notices.current:showPending?[...seed.context.entryIds,"",""]:seed.context.entryIds,[seed,showPending]);
  const paged=usePagedChatHistory({sessionId:"paged",data:seed,messages:baseMessages,entryIds:baseIds,modelChanges:notices.current,scrollContainer:scroll,
    visible:true,preserveViewport:()=>history.current.preserveViewport(),reloadTail:async()=>{},onTimingIds:useRef(()=>{}).current});
  useEffect(()=>{if(target&&focus.current===target&&paged.entryIds.includes(target)){focus.current=null;history.current.revealEntry(target)}},[target,paged.entryIds]);
  window.jumpHistory=async id=>{if(await paged.jumpToEntry(id)){focus.current=id;setTarget(id)}};
  window.jumpLatest=async()=>{setTarget(null);await paged.jumpToLatest();requestAnimationFrame(()=>scroll.current.scrollTop=scroll.current.scrollHeight)};
  window.loadedEntries=paged.entryIds;
  window.historyAnchored=paged.anchored;
  window.promptKeys=paged.messages.map(message=>message.clientPromptId).filter(Boolean);
  const rejoined=Boolean(target&&!paged.anchored);
  return <I18nProvider><main><header>Paged history</header><div id="scroll" ref={scroll}><div className="chat-column">
    <ChatHistory messages={paged.messages} entryIds={paged.entryIds} busy={rejoined} streaming={rejoined}
      streamingMessage={rejoined?{role:"assistant",provider:"fixture",model:"fixture",content:[{type:"text",text:"REATTACHED_LIVE_RESPONSE"}]}:null} isNew={false} forkingEntryId={null}
      highlightedEntryId={target} lastUserMsgRef={last} pendingScrollToUserRef={pending} scrollContainer={scroll} handleRef={history} sessionId="paged" />
    </div></div>{pinned&&<ChatMinimap messages={paged.messages} entryIds={paged.entryIds} timeline={paged.timeline} scrollContainer={scroll} onOpenTimeline={paged.loadTimeline}/>}</main></I18nProvider>;
}
function FlowFixture(){
  const [enabled,setEnabled]=useState(false);
  window.enableFlow=setEnabled;
  const [open,setOpen]=useState(false);
  const [done,setDone]=useState(false);
  const [next,setNext]=useState(false);
  const [live,setLive]=useState(null);
  const call=(toolCallId,toolName,input)=>({type:"toolCall",toolCallId,toolName,input});
  const result=(toolCallId,text,extra)=>({role:"toolResult",toolCallId,content:[{type:"text",text}],...extra});
  const agent={agentId:"child",parentSessionId:"fixture",parentToolCallId:"agent",agentType:"reviewer",description:"检查移动端布局",
    startedAt:1,attempt:1,revision:1,background:true,totalToolUseCount:1,totalTokens:80,status:"running",currentActivity:"读取样式表",result:""};
  const messages=[{role:"user",content:"先看看项目结构"},{role:"assistant",content:[{type:"text",text:"项目目录已确认"}]},
    {role:"user",content:"检查聊天窗口在手机上的显示效果",clientPromptId:"current"},
    {role:"assistant",content:[{type:"text",text:"先核对窗口结构和移动端布局。"},call("read","read",{path:"components/ChatWindow.tsx"}),call("agent","Agent",{description:agent.description})]},
    result("read","已读取窗口组件"),result("agent","launched",{details:{subagent:agent}}),
    {role:"assistant",timestamp:2000,content:[{type:"text",text:"接下来运行界面测试。"},call("test","bash",{command:"npm run test",description:"验证聊天窗口的移动端布局"})]},
    result("test",done?"exit 1":"运行界面测试…",{isStreaming:!done,isError:done,timestamp:7000,durationMs:123})];
  if(done) messages.push({role:"custom",customType:"piora-subagent-completion",details:{subagent:{...agent,revision:2,status:"completed",endedAt:12001,result:"布局正常"}}});
  if(next) messages.push({role:"user",content:"继续",clientPromptId:"next",sendUnconfirmed:true,sendError:"等待发送回执"});
  window.reply=()=>setLive({role:"assistant",content:[{type:"text",text:"正在生成回复"}]});
  window.finish=()=>setDone(true);
  window.next=()=>setNext(true);
  return <I18nProvider><main><TurnFlow enabled={enabled} open={open} onChange={setOpen} messages={messages}
    entryIds={messages.map((_,i)=>String(i))} active={!done||!!live} live={live} phase="正在运行命令" sessionId="fixture">
    <div id="original" style={{height:"100%",overflow:"auto"}}><div style={{height:1800}}>会话内容</div></div>
  </TurnFlow></main></I18nProvider>;
}
function App(){
  const [done,finish]=useState(false), [output,setOutput]=useState("old line\\none\\ntwo\\nthree"), [attention,setAttention]=useState(false), [draft,setDraft]=useState(null);
  const [failed,setFailed]=useState(false), [next,setNext]=useState(false), [mixed,setMixed]=useState(false), [activities,setActivities]=useState(false);
  const [activityCommand,setActivityCommand]=useState("Get-Content Z:/workspace/CreateMyCard/docs/project-overview.md -TotalCount 80");
  const [activityDescription,setActivityDescription]=useState();
  const scroll=useRef(null), lastUser=useRef(null), pending=useRef(false), history=useRef(null);
  const review=location.search.includes("review-payload");
  const user={role:"user",content:"修复 Shell 实时输出的问题",timestamp:Date.now()-15000};
  const assistant={role:"assistant",content:[{type:"thinking",thinking:"检查事件传递与输出更新。"},{type:"toolCall",toolCallId:"shell",toolName:"bash",input:{command:"npm run test"}}],timestamp:user.timestamp+1000};
  const result={role:"toolResult",toolCallId:"shell",isError:failed,isStreaming:!done,content:[{type:"text",text:output}],timestamp:user.timestamp+12000};
  const messages=[user,assistant,result,{role:"assistant",content:[{type:"toolCall",toolCallId:"shell2",toolName:"powershell",input:{command:"echo second",description:"检查第二条命令的输出"}},
    {type:"toolCall",toolCallId:"shell3",toolName:"bash",input:{command:"echo third"}}],timestamp:user.timestamp+13000},
    {role:"toolResult",toolCallId:"shell2",isStreaming:!done,content:[{type:"text",text:"second command output"}],timestamp:user.timestamp+15000},
    {role:"toolResult",toolCallId:"shell3",isStreaming:!done,content:[{type:"text",text:"third command output"}],timestamp:user.timestamp+18000}];
  if(attention) messages.push({role:"assistant",content:[{type:"toolCall",toolCallId:"wait",toolName:"browser",input:{action:"wait_for_user",purpose:"confirmation",reason:"请完成登录"}}]});
  if(done) messages.push({role:"assistant",content:[{type:"text",text:"## 已修复 Shell 实时输出\\n\\n执行日志现在会实时更新。\\n\\n- 运行时显示最新输出\\n- 支持展开查看完整日志"}],timestamp:user.timestamp+19000});
  if(next) messages.push({role:"user",content:"下一轮输入",timestamp:user.timestamp+20000});
  if(mixed) messages.splice(0,messages.length,user,{...assistant,content:[{type:"text",text:"先说明计划"},{type:"toolCall",toolCallId:"shell",toolName:"bash",input:{command:"echo checked"}},{type:"text",text:"中途说明"},{type:"thinking",thinking:"",deferred:true},{type:"text",text:"最后的说明"}]},result,{role:"assistant",content:[{type:"text",text:Array.from({length:80},(_,i)=>"段落 "+i+"：用于验证阅读位置和历史加载。").join("\\n\\n")}],timestamp:user.timestamp+19000});
  window.mix=()=>{setMixed(true);finish(true)};
  if(activities) {
    const tools=[{toolName:"read",input:{path:"README.md",offset:10,limit:20}},{toolName:"ls",input:{path:"src"}},{toolName:"grep",input:{pattern:"test"}},{toolName:"find",input:{pattern:"*.md",path:"docs"}},{toolName:"write",input:{path:"notes.md",content:"updated"}},{toolName:"powershell",input:{command:activityCommand,description:activityDescription}}];
    const outputs=[Array.from({length:20},(_,i)=>"saved source line "+(i+10)+(i===2?" long code".repeat(80):"")).join("\\n")+"\\n\\n[7 more lines in file. Use offset=30 to continue.]", "components/\\nmain.ts", "src/main.ts-4- before\\nsrc/main.ts:5: test example\\nsrc/other.ts:8: second test", "guide.md\\nintro.md", "ok", "ok"];
    messages.splice(0,messages.length,user,{...assistant,content:[{type:"thinking",thinking:"先查看文件，再验证。"},...tools.map((tool,i)=>({type:"toolCall",toolCallId:"activity"+i,...tool}))]},
      ...tools.map((tool,i)=>({role:"toolResult",toolCallId:"activity"+i,toolName:tool.toolName,content:[{type:"text",text:outputs[i]}]})));
  }
  if(location.search.includes("deferred")) messages.splice(0,messages.length,user,
    {role:"assistant",content:[{type:"toolCall",toolCallId:"deferred-write",toolName:"write",input:{path:"huge.md",content:"preview"},deferredInput:true,deferredEntryId:"input"}]},
    {role:"toolResult",toolCallId:"deferred-write",toolName:"write",content:[{type:"text",text:"output preview"}],
      deferredPayload:true,deferredEntryId:"result",details:{path:"huge.md",deferredPatch:{added:1,removed:1}}});
  if(review) messages.splice(0,messages.length,user,...${JSON.stringify(projectedReview)});
  window.activities=(command,description)=>{if(command)setActivityCommand(command);setActivityDescription(description);setActivities(true);finish(true)};
  window.next=()=>setNext(true);
  window.setLog=setOutput;
  window.advance=()=>setOutput("old line\\r\\none\\r\\ntwo\\r\\nthree\\r\\nfour\\r\\nfive");
  window.advanceAgain=()=>setOutput("old line\\none\\ntwo\\nthree\\nfour\\nfive\\nsix");
  window.think=()=>setDraft({role:"assistant",content:[{type:"thinking",thinking:"正在验证新输出"},{type:"text",text:"正在流式生成的正式回复"}],timestamp:Date.now()});
  window.finish=()=>{setDraft(null);finish(true)}; window.waitForUser=()=>{finish(false);setAttention(true)};
  window.reason=()=>setDraft({role:"assistant",content:[{type:"thinking",thinking:"LIVE_REASONING"}],timestamp:Date.now()});
  window.streamThinking=(thinking)=>setDraft({role:"assistant",content:[{type:"thinking",thinking}],timestamp:Date.now()});
  window.answer=()=>setDraft({role:"assistant",content:[{type:"thinking",thinking:"LIVE_REASONING"},{type:"text",text:"LIVE_FINAL_ANSWER"}],timestamp:Date.now()});
  window.fail=()=>{setFailed(true);finish(true)};
  window.revealEntry=(id)=>history.current.revealEntry(id);
  return <I18nProvider><main><header>Piora</header>
    <div id="scroll" className="overflow-y-auto" ref={scroll}><div className="chat-column">
      <ChatHistory messages={messages} entryIds={review?["u",...${JSON.stringify(reviewIds)}]:mixed?["u","mixed","r","answer"]:["u","a","r","a2","r2","r3",...(attention?["wait"]:[]),...(done?["answer"]:[]),...(next?["next"]:[])]} compactProcess directProcess={location.search.includes("direct")}
        streamingMessage={draft} busy={!done&&!review} streaming={Boolean(draft)} isNew={false} forkingEntryId={null} highlightedEntryId={null} lastUserMsgRef={lastUser}
        pendingScrollToUserRef={pending} scrollContainer={scroll} handleRef={history} sessionId="fixture" cwd="Z:/workspace/CreateMyCard" onOpenFile={path=>window.openedFile=path} onDeleteMessage={async()=>{}} />
    </div></div><footer>发送消息…</footer></main></I18nProvider>;
}
createRoot(document.getElementById("root")).render(location.search.includes("flow")?<FlowFixture/>:location.search.includes("paged")?<PagedApp/>:<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1200, height: 900 } });
    const errors = [];
    const thinkingRequests = [];
    const payloadRequests = [];
    const reviewRequests = [];
    const pageRequests = [];
    const olderRequested = Promise.withResolvers();
    const releaseOlder = Promise.withResolvers();
    const testPage = (start, end, older, newer) => ({ sessionId: "paged", leafId: "12100", filePath: "fixture.jsonl", tree: [],
      context: { entryIds: Array.from({ length: end - start }, (_, i) => String(start + i)),
        messages: Array.from({ length: end - start }, (_, i) => ({ role: "user", content: "历史问题 " + (start + i) })) },
      historyPage: { older, newer, contextVersion: "fixed", isTail: !newer, totalVisibleCount: 12100 } });
    await context.route("http://compact.test/**", async (route) => {
      const url = new URL(route.request().url());
      const { pathname, searchParams } = url;
      if (pathname === "/api/sessions/paged") {
        pageRequests.push(url.search);
        if (searchParams.get("view") === "timeline") return route.fulfill({ json: { timeline: [{ entryId: "100", preview: "历史问题 100" }] } });
        if (searchParams.has("older")) {
          olderRequested.resolve();
          await releaseOlder.promise;
          return route.fulfill({ json: testPage(12031, 12061, null, "later") });
        }
        if (searchParams.has("around")) return route.fulfill({ json: testPage(90, 110, "earlier", "later") });
        if (searchParams.get("newer") === "later") return route.fulfill({ json: testPage(110, 140, "previous", "tail") });
        if (searchParams.get("newer") === "tail") {
          const page = testPage(12081, 12101, "previous", null);
          page.context.messages.at(-1).clientPromptId = "merged";
          return route.fulfill({ json: page });
        }
      }
      if (pathname.endsWith("/payload")) {
        const kind = searchParams.get("kind");
        const id = pathname.split("/").at(-2);
        if (reviewMessages[id]) {
          reviewRequests.push(id);
          const entry = reviewMessages[id];
          return route.fulfill({ json: kind === "toolCall" ? { block: entry.content.find(block => block.toolCallId === searchParams.get("toolCallId")) }
            : kind === "toolResult" ? { result: entry } : { message: entry } });
        }
        payloadRequests.push(kind);
        return route.fulfill({ json: kind === "toolCall"
          ? { block: { type: "toolCall", toolCallId: "deferred-write", toolName: "write", input: { path: "huge.md", content: "FULL_INPUT" } } }
          : { result: { role: "toolResult", toolCallId: "deferred-write", toolName: "write", content: [{ type: "text", text: "FULL_OUTPUT" }],
            details: { path: "huge.md", diff: "--- a/huge.md\n+++ b/huge.md\n@@ -1 +1 @@\n-old output\n+full diff line\n" } } } });
      }
      if (pathname.endsWith("/thinking")) {
        thinkingRequests.push(route.request().url());
        return route.fulfill({json:{thinking:"历史完整思考内容"}});
      }
      if (pathname.endsWith("/subagents")) return route.fulfill({ json: searchParams.get("transcript") ? {
        records: [{ agentId: "child", attempt: 1 }], transcript: { before: null, entries: [
          {id:"sub1",role:"assistant",text:"子代理记录已载入"},
          {id:"sub2",role:"toolCall",toolName:"bash",toolSummary:"npm run test -- " + "long-".repeat(24)},
        ] },
      } : { records: [] } });
      if (pathname.startsWith("/api/")) return route.fulfill({ json: { success: true, data: {} } });
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}
        body{height:100vh;overflow:hidden;background:#faf6f3;font-family:var(--ui-font-family)}main{max-width:900px;margin:24px auto;height:calc(100vh - 48px);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--border);border-radius:14px}
        header{padding:16px 24px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between}header button{font-size:13px;color:var(--accent)}
        #scroll{overflow:auto;flex:1;min-height:0;padding:24px}.chat-column{max-width:760px;margin:auto}footer{margin:16px;padding:16px;border:1px solid var(--border);border-radius:12px;color:var(--text-muted)}
        </style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    async function switchLocale(page, locale, heading, expected, sender) {
      const stored = sender ? locale : await page.evaluate(() => localStorage.getItem("pi-locale"));
      if (sender) {
        await sender.evaluate(value => localStorage.setItem("pi-locale", value), locale);
      } else {
        await page.evaluate(value => window.dispatchEvent(new StorageEvent("storage", {
          key: "pi-locale", newValue: value,
        })), locale);
      }
      await page.locator(`html[lang="${locale}"]`).waitFor();
      // The document language changes before React commits the translated UI.
      await heading.filter({ hasText: expected }).first().waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-locale")), stored,
        "a tab receiving a language change must not write the event back to shared storage");
    }
    const flow = await context.newPage();
    flow.setDefaultTimeout(6000);
    flow.on("pageerror", error => errors.push(error.message));
    await flow.goto("http://compact.test/?flow");
    await flow.addStyleTag({ path: path.join(repo, "components/SubagentTaskCard.module.css") });
    for (const name of ["TurnFlow","FlowDetails","FlowViewport"]) {
      await flow.addStyleTag({ path: path.join(repo, "components/workflow", name + ".module.css") });
    }
    await flow.locator("#original").evaluate(el => { el.scrollTop = 420; });
    const trigger = flow.getByRole("button", { name: /^工作流/ });
    assert.equal(await flow.locator("[data-turn-flow], [data-flow-toggle]").count(), 0);
    assert.equal(await flow.locator("#original").isVisible(), true);
    await flow.evaluate(() => window.enableFlow(true));
    await trigger.click();
    const graph = flow.getByRole("region", { name: "工作流" });
    await graph.getByText("读取样式表").waitFor();
    assert.equal(await flow.locator("#original").isVisible(), false);
    assert.equal(await graph.locator('[data-state="running"]').count(), 2);
    assert.deepEqual(await graph.locator("[data-flow-kind]").evaluateAll(nodes => nodes.map(node=>node.dataset.flowKind)),
      ["user","assistant","tool","agent","assistant","tool"]);
    const world = graph.locator("[data-flow-world]");
    assert.equal(await world.locator("svg.edges > path").count(), 6);
    assert.equal(await world.locator("svg.edges > path.running").count(), 1);
    await flow.locator("[data-turn-flow]").screenshot({ path: path.join(repo, ".verification/turn-flow.png") });
    const scaleFlow = size => flow.evaluate(size => window.dispatchEvent(new StorageEvent("storage", {
      key: "pi-font-preference:v1", newValue: JSON.stringify({ size }),
    })), size);
    const firstTool = graph.locator('[data-flow-kind="tool"]').first();
    const originalHeight = await firstTool.evaluate(node => node.offsetHeight);
    const originalFont = await firstTool.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    const transform = () => world.evaluate(el => el.style.transform);
    const initial = await transform();
    for (const size of [24, 48]) {
      await scaleFlow(size);
      await flow.waitForFunction(size => document.documentElement.dataset.uiFontSize === String(size), size);
      assert.ok(await firstTool.evaluate(node => parseFloat(getComputedStyle(node).fontSize)) > originalFont);
      assert.ok(await firstTool.evaluate(node => node.offsetHeight) > originalHeight);
      assert.ok(await world.locator("[data-flow-kind]").evaluateAll(nodes => nodes.every(node =>
        node.scrollHeight <= node.clientHeight && [...node.children].every(child => child.scrollHeight <= child.clientHeight + 1)
      )), "node labels and outputs must fit vertically at UI size " + size);
    }
    await scaleFlow(14);
    // The node can resize before ResizeObserver updates the viewport's follow position.
    await flow.waitForFunction(({ height, initial }) => {
      return document.querySelector('[data-flow-kind="tool"]').offsetHeight === height &&
        document.querySelector('[data-flow-world]').style.transform === initial;
    }, { height: originalHeight, initial });
    await graph.locator('[data-flow-action="in"]').click();
    assert.notEqual(await transform(), initial);
    const zoomed = await transform();
    const bounds = await graph.locator("[data-flow-viewport]").boundingBox();
    await flow.mouse.move(bounds.x+14,bounds.y+80);
    await flow.mouse.down();
    await flow.mouse.move(bounds.x+70,bounds.y+135,{steps:5});
    await flow.mouse.up();
    assert.notEqual(await transform(), zoomed);
    await graph.locator('[data-flow-action="follow"]').click();
    assert.equal(await transform(), initial);
    const commandNode = graph.locator('[data-flow-kind="tool"]').filter({ hasText: "npm run test" });
    assert.equal(await commandNode.locator("strong").innerText(), "验证聊天窗口的移动端布局");
    assert.equal(await commandNode.getAttribute("data-state"), "running");
    await commandNode.getByText("npm run test").click();
    const inspector = graph.locator("[data-flow-details]");
    await inspector.getByText("运行界面测试…").waitFor();
    assert.equal(await inspector.locator("h3").innerText(), "验证聊天窗口的移动端布局");
    assert.equal(await inspector.locator("pre").first().innerText(), "npm run test");
    const englishGraph = flow.locator("[data-turn-flow]");
    await switchLocale(flow, "en", englishGraph.locator("[data-flow-details] h3"), "Run tests");
    assert.equal(await englishGraph.locator('[data-flow-kind="tool"]').filter({ hasText: "npm run test" }).locator("strong").innerText(), "Run tests");
    assert.equal(await englishGraph.locator("[data-flow-details] h3").innerText(), "Run tests");
    assert.equal(await englishGraph.locator("[data-flow-details] pre").first().innerText(), "npm run test");
    await switchLocale(flow, "zh-CN", inspector.locator("h3"), "验证聊天窗口的移动端布局");
    assert.equal(await inspector.locator("h3").innerText(), "验证聊天窗口的移动端布局");
    assert.equal(await inspector.getByText("123 ms").count(), 0);
    await flow.evaluate(() => window.finish());
    await inspector.getByText("exit 1").waitFor();
    assert.equal(await commandNode.locator("strong").innerText(), "验证聊天窗口的移动端布局");
    assert.equal(await commandNode.getAttribute("data-state"), "failed");
    assert.equal(await inspector.getByText("123 ms").count(), 1, "show only the SDK duration, excluding queue and generation time");
    assert.equal(await graph.locator('[data-state="failed"]').count(), 1);
    await flow.keyboard.press("Escape");
    await inspector.waitFor({state:"detached"});
    await graph.locator('[data-flow-action="fit"]').click();
    await graph.getByText("检查移动端布局").click();
    await inspector.getByText("布局正常").waitFor();
    assert.equal(await inspector.getByText("12s", { exact: true }).count(), 1);
    await inspector.locator("[data-flow-transcript]").click();
    await inspector.getByText("子代理记录已载入").waitFor();
    assert.ok(await inspector.locator(".toolArgPill").evaluate(pill => {
      const list = pill.closest(".timelineList");
      return pill.scrollWidth > pill.clientWidth && pill.title === pill.textContent
        && getComputedStyle(pill).textOverflow === "ellipsis" && list.scrollWidth <= list.clientWidth
        && pill.getBoundingClientRect().right <= pill.closest(".entryCard").getBoundingClientRect().right;
    }), "long tool arguments must truncate inside the subagent card and preserve the tooltip");
    assert.ok(await graph.locator("[data-flow-viewport]").evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return [...el.querySelectorAll("[data-flow-kind]")].every(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= bounds.left && rect.right <= bounds.right;
      });
    }), "when the graph fits, the inspector should leave both branches visible");
    await flow.locator("[data-turn-flow]").screenshot({ path: path.join(repo, ".verification/turn-flow-agent.png") });
    await flow.evaluate(() => document.documentElement.classList.add("dark"));
    await flow.locator("[data-turn-flow]").screenshot({ path: path.join(repo, ".verification/turn-flow-dark.png") });
    await flow.setViewportSize({ width: 340, height: 720 });
    assert.ok(await graph.evaluate(el => el.scrollWidth <= el.clientWidth && el.querySelector("[data-flow-details]").scrollWidth <= el.clientWidth));
    await flow.keyboard.press("Escape");
    await inspector.waitFor({state:"detached"});
    const picker = flow.getByRole("combobox",{name:"选择对话轮次"});
    await picker.selectOption("0");
    await graph.getByText("项目目录已确认").waitFor();
    await flow.evaluate(() => window.next());
    await graph.getByText("项目目录已确认").waitFor();
    await picker.selectOption("");
    await flow.evaluate(() => window.reply());
    await graph.getByText("正在生成回复").waitFor();
    assert.equal(await graph.locator('[data-flow-kind="user"]').getAttribute("data-state"),"pending");
    assert.equal(await graph.locator('[data-flow-kind="tool"]').count(), 0);
    await flow.getByRole("button", { name:"对话", exact:true }).click();
    assert.equal(await flow.locator("#original").evaluate(el=>el.scrollTop),420);
    await trigger.click();
    await graph.waitFor();
    await flow.evaluate(() => window.enableFlow(false));
    await graph.waitFor({ state: "detached" });
    assert.equal(await trigger.count(), 0);
    assert.equal(await flow.locator("#original").isVisible(), true);
    assert.equal(await flow.locator("#original").evaluate(el=>el.scrollTop),420);
    await flow.close();
    const paged = await context.newPage();
    paged.on("pageerror", error => errors.push(error.message));
    await paged.goto("http://compact.test/?paged");
    await paged.locator('[data-chat-entry-id="12100"]').waitFor();
    const viewport = paged.locator("#scroll");
    await viewport.hover();
    const distanceToOlderTrigger = await viewport.evaluate(element => element.scrollTop - 215);
    assert.ok(distanceToOlderTrigger > 0, "the first page starts at the active tail");
    await paged.mouse.wheel(0, -distanceToOlderTrigger);
    await olderRequested.promise;
    await paged.waitForFunction(() => document.querySelector("#scroll").scrollTop < 360);
    await paged.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const anchor = await paged.evaluate(() => {
      const viewport = document.querySelector("#scroll").getBoundingClientRect();
      const row = [...document.querySelectorAll("[data-chat-entry-id]")].find(node => node.getBoundingClientRect().bottom > viewport.top + 28);
      return { id: row.dataset.chatEntryId, top: row.getBoundingClientRect().top };
    });
    releaseOlder.resolve();
    await paged.waitForFunction(() => window.loadedEntries?.[0] === "12031");
    await paged.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const anchorAfter = await paged.evaluate(id => {
      const viewport = document.querySelector("#scroll");
      const row = document.querySelector('[data-chat-entry-id="' + id + '"]');
      const mounted = [...document.querySelectorAll("[data-chat-entry-id]")].map(element => element.dataset.chatEntryId);
      return { top: row?.getBoundingClientRect().top ?? null, scrollTop: viewport.scrollTop, mounted: [mounted[0], mounted.at(-1)] };
    }, anchor.id);
    assert.notEqual(anchorAfter.top, null, "the previous reading row is still mounted: " + JSON.stringify({ anchor, anchorAfter }));
    assert.ok(Math.abs(anchorAfter.top - anchor.top) <= 2, "prepending keeps the visible reading anchor: " + anchor.top + " → " + anchorAfter.top);
    await paged.evaluate(() => window.jumpHistory("100"));
    await paged.locator('[data-chat-entry-id="100"].is-search-target').waitFor();
    assert.ok(pageRequests.some(query => query.includes("around=100")));
    const scrollDown = async () => {
      await viewport.hover();
      await paged.mouse.wheel(0, 40_000);
    };
    const readNewer = async cursor => {
      const response = paged.waitForResponse(value => new URL(value.url()).searchParams.get("newer") === cursor);
      await scrollDown();
      assert.equal((await response).status(), 200);
    };
    await readNewer("later");
    await paged.waitForFunction(() => window.loadedEntries?.includes("139"));
    assert.equal(await paged.evaluate(() => new Set(window.loadedEntries).size), 50);
    await paged.evaluate(() => window.jumpLatest());
    await paged.locator('[data-chat-entry-id="12100"]').waitFor();
    await paged.evaluate(() => window.jumpHistory("100"));
    await paged.locator('[data-chat-entry-id="100"].is-search-target').waitFor();
    await readNewer("later");
    await paged.waitForFunction(() => window.loadedEntries?.includes("139"));
    assert.equal(await paged.evaluate(() => window.historyAnchored), true);
    await readNewer("tail");
    await paged.waitForFunction(() => window.loadedEntries?.includes("12100") && !window.historyAnchored);
    assert.deepEqual(await paged.evaluate(() => window.promptKeys), ["merged", "local"]);
    assert.equal(await paged.evaluate(() => new Set(window.loadedEntries.filter(Boolean)).size), 90);
    await scrollDown();
    await paged.getByText("REATTACHED_LIVE_RESPONSE", { exact: true }).waitFor();
    await paged.close();
    const pinned = await context.newPage();
    pinned.on("pageerror", error => errors.push(error.message));
    await pinned.addInitScript(() => localStorage.setItem("piora:chat-timeline-pinned:v1", "true"));
    const timelineResponse = pinned.waitForResponse(response => new URL(response.url()).searchParams.get("view") === "timeline");
    await pinned.goto("http://compact.test/?paged&pinned");
    assert.equal((await timelineResponse).status(), 200, "a pinned timeline loads after the first history page");
    await pinned.evaluate(() => localStorage.removeItem("piora:chat-timeline-pinned:v1"));
    await pinned.close();

    const deferred = await context.newPage();
    deferred.on("pageerror", error => errors.push(error.message));
    await deferred.goto("http://compact.test/?direct&deferred");
    await deferred.locator(".file-change-card").waitFor();
    assert.deepEqual(payloadRequests, [], "a collapsed file change performs no payload reads");
    const fileChangeToggle = deferred.locator(".file-change-card .file-change-toggle");
    await fileChangeToggle.click();
    await deferred.locator(".file-change-diff").getByText("full diff line", { exact: true }).waitFor();
    assert.deepEqual(payloadRequests.slice().sort(), ["toolCall", "toolResult"]);
    await fileChangeToggle.click();
    await fileChangeToggle.click();
    await deferred.locator(".file-change-diff").waitFor();
    assert.equal(payloadRequests.length, 2, "reopening uses the bounded payload cache");
    await deferred.close();

    const review = await context.newPage();
    review.on("pageerror", error => errors.push(error.message));
    await review.setViewportSize({ width: 1400, height: 2300 });
    await review.goto("http://compact.test/?direct&review-payload");
    const plan = review.getByTestId("proposed-plan-card");
    await plan.getByText("PLAN_FULL_BODY", { exact: true }).waitFor();
    assert.ok(reviewRequests.includes("review-plan") && reviewRequests.includes("review-plan-result"));
    const qa = review.getByTestId("user-input-history-disclosure");
    await qa.getByRole("button", { name: /2/ }).waitFor();
    assert.ok(!reviewRequests.includes("review-questions") && !reviewRequests.includes("review-answers"));
    await qa.getByRole("button").click();
    await qa.getByText("Second full question", { exact: true }).waitFor();
    await qa.getByText("FULL_QA_ANSWER", { exact: true }).waitFor();
    const fileCard = review.locator('[data-file-change-path="review-exact-path.md"]');
    await fileCard.waitFor();
    assert.equal(await fileCard.count(), 1);
    const assistantRows = review.locator('[data-chat-entry-id="review-assistant"]');
    const expand = assistantRows.locator(".message-user-expand");
    const finalSegment = expand.last().locator("xpath=ancestor::*[@data-chat-entry-id][1]");
    await expand.last().click();
    await review.getByText(/RESTORED_LAST_SEGMENT/).waitFor();
    assert.equal(await finalSegment.locator('[data-file-change-path="review-exact-path.md"]').count(), 0, "expanding the final segment never replays its preceding tool card");
    assert.equal(await fileCard.count(), 1);
    assert.equal(await review.getByText(/RESTORED_FIRST_SEGMENT/).count(), 0);
    await expand.first().click();
    await review.getByText(/RESTORED_FIRST_SEGMENT/).waitFor();
    assert.equal(reviewRequests.filter(id => id === "review-assistant").length, 1);
    await review.close();

    if (process.env.PIORA_ERROR_SCREENSHOTS) {
      const preview = await context.newPage();
      await preview.goto("http://compact.test/?auto");
      await preview.locator(".compact-process-toggle").waitFor();
      await preview.evaluate(() => { window.setLog("Error: 测试失败，预期输出与实际结果不一致\n请检查命令输出后重试。"); window.fail(); });
      await preview.waitForFunction(() => document.querySelector('.compact-process-toggle')?.getAttribute('aria-expanded') === 'false');
      const folder = path.join(repo, ".verification/error-collapse");
      await mkdir(folder, {recursive:true});
      await preview.locator(".markdown-assistant-message h2").waitFor();
      await preview.screenshot({path:path.join(folder,"collapsed.png")});
      await preview.locator(".compact-process-toggle").click();
      await preview.waitForFunction(() => document.querySelector('.command-execution-toggle')?.getAttribute('aria-expanded') === 'true');
      await preview.screenshot({path:path.join(folder,"expanded.png")});
      await preview.close();
    }
    const direct = await context.newPage();
    await direct.goto("http://compact.test/?direct");
    await direct.locator(".command-execution-card").first().waitFor();
    assert.equal(await direct.locator(".compact-process-toggle").count(), 0);
    assert.equal(await direct.locator(".command-execution-card").count(), 3);
    await direct.locator(".command-execution-toggle").first().click();
    await direct.locator(".command-output-section").waitFor();
    await direct.evaluate(() => { window.finish(); window.next(); });
    await direct.getByText("下一轮输入", { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await direct.locator(".compact-process-toggle").count(), 0);
    assert.equal(await direct.locator(".command-execution-card").count(), 3);
    await direct.evaluate(() => window.activities());
    await direct.getByText("notes.md", { exact: true }).first().waitFor();
    assert.equal(await direct.locator(".compact-process-toggle").count(), 0);
    await direct.close();
    const automatic = await context.newPage();
    automatic.on("pageerror", error=>errors.push(error.message));
    await automatic.goto("http://compact.test/?auto");
    const automaticHeading=automatic.locator('.compact-process-toggle');
    await automaticHeading.waitFor();
    assert.equal(await automaticHeading.getAttribute('aria-expanded'),'true');
    await automatic.evaluate(()=>window.reason());
    await automatic.getByText('LIVE_REASONING',{exact:true}).waitFor();
    assert.equal(await automatic.locator('.thinking-block-trigger').last().getAttribute('aria-expanded'),'true');
    const makeThinkingLines = (count) => Array.from({ length: count }, (_, index) => `思考步骤 ${index + 1}：分析当前布局与滚动行为。`).join("\n\n");
    await automatic.evaluate((text) => window.streamThinking(text), makeThinkingLines(20));
    const thinkingViewport = automatic.locator('.thinking-block-content.is-streaming').last();
    await thinkingViewport.getByText('思考步骤 20：分析当前布局与滚动行为。', { exact: true }).waitFor();
    await automatic.waitForFunction(() => {
      const box = document.querySelector('.thinking-block-content.is-streaming');
      return Boolean(box && box.scrollHeight > box.clientHeight + 80 && Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop) <= 2);
    });
    const streamingMetrics = await thinkingViewport.evaluate((box) => ({
      clientHeight: box.clientHeight,
      scrollHeight: box.scrollHeight,
      scrollTop: box.scrollTop,
    }));
    assert.ok(streamingMetrics.clientHeight <= 222, `streaming thinking must keep a bounded height: ${JSON.stringify(streamingMetrics)}`);
    await thinkingViewport.hover();
    await automatic.mouse.wheel(0, -180);
    await automatic.waitForFunction(() => {
      const box = document.querySelector('.thinking-block-content.is-streaming');
      return Boolean(box && box.scrollHeight - box.clientHeight - box.scrollTop > 40);
    });
    const pausedThinkingTop = await thinkingViewport.evaluate((box) => box.scrollTop);
    await automatic.evaluate((text) => window.streamThinking(text), makeThinkingLines(24));
    await thinkingViewport.getByText('思考步骤 24：分析当前布局与滚动行为。', { exact: true }).waitFor();
    await automatic.waitForTimeout(80);
    const afterPausedGrowth = await thinkingViewport.evaluate((box) => box.scrollTop);
    assert.ok(Math.abs(afterPausedGrowth - pausedThinkingTop) <= 2, `scrolling up inside thinking must pause auto-follow: ${pausedThinkingTop} -> ${afterPausedGrowth}`);
    await thinkingViewport.hover();
    await automatic.mouse.wheel(0, 1200);
    await automatic.waitForFunction(() => {
      const box = document.querySelector('.thinking-block-content.is-streaming');
      return Boolean(box && Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop) <= 2);
    });
    await automatic.evaluate((text) => window.streamThinking(text), makeThinkingLines(27));
    await thinkingViewport.getByText('思考步骤 27：分析当前布局与滚动行为。', { exact: true }).waitFor();
    await automatic.waitForFunction(() => {
      const box = document.querySelector('.thinking-block-content.is-streaming');
      return Boolean(box && Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop) <= 2);
    });
    await automatic.evaluate(()=>window.answer());
    await automatic.getByText('LIVE_FINAL_ANSWER',{exact:true}).waitFor();
    await automatic.waitForFunction(()=>document.querySelectorAll('.thinking-block-trigger')[1]?.getAttribute('aria-expanded')==='false');
    await automatic.evaluate(()=>window.finish());
    await automatic.locator('.markdown-assistant-message h2').waitFor();
    assert.equal(await automaticHeading.getAttribute('aria-expanded'),'false');
    assert.equal(await automatic.locator('.thinking-block,.command-execution-card').count(),0);
    assert.equal(await automatic.locator('.compact-process-group').count(),1);
    await automaticHeading.click();
    await automatic.locator('.command-execution-card').first().waitFor();
    assert.equal(await automatic.locator('.command-execution-card').count(),3);
    const automaticOutput=path.join(repo,'.verification/automatic-process');await mkdir(automaticOutput,{recursive:true});
    await automaticHeading.click();
    await automatic.screenshot({path:path.join(automaticOutput,'completed-folded.png')});
    await automatic.close();
    const page = await context.newPage();
    const screenshot = async (name) => {
      if (!process.env.PIORA_COMPACT_SCREENSHOTS) return;
      const output = path.join(repo, "test-results", "compact-process");
      await mkdir(output, { recursive: true });
      await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
    };
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("http://compact.test/");
    await page.locator(".command-execution-card").first().waitFor();
    assert.equal(await page.locator(".command-output-section").count(), 0);
    assert.equal(await page.locator(".message-row-assistant .message-response-meta").count(), 0);
    assert.equal(await page.locator(".message-row-assistant .message-delete-button").count(), 0);
    const gaps = await page.locator(".command-execution-card").evaluateAll(cards => cards.slice(1).map((card, index) => card.getBoundingClientRect().top - cards[index].getBoundingClientRect().bottom));
    assert.equal(gaps.length, 2);
    for (const gap of gaps) assert.ok(Math.abs(gap) < 0.5, `consecutive shell spacing: ${gap}`);
    assert.ok(await page.locator(".chat-process-stack, .chat-process-stack .chat-disclosure--surface").evaluateAll(elements => elements.every(element => {
      const style = getComputedStyle(element);
      return style.borderTopWidth === "0px" && style.borderBottomWidth === "0px" && style.backgroundColor === "rgba(0, 0, 0, 0)";
    })));
    assert.equal(await page.locator(".compact-process-group").count(), 1);
    assert.equal(await page.locator(".chat-process-stack-heading").count(), 0);
    const commandLabels = ["运行测试", "检查第二条命令的输出", "运行命令"];
    assert.deepEqual(await page.locator(".command-execution-card .chat-disclosure-label").allInnerTexts(), commandLabels);
    assert.ok(await page.locator(".command-execution-toggle").evaluateAll(rows => rows.every(row =>
      Math.abs(row.querySelector(".chat-disclosure-label").getBoundingClientRect().top - row.querySelector(".command-summary-preview").getBoundingClientRect().top) < 1
    )), "short titles and commands share a line");
    assert.equal(await page.locator("[data-tool-activity], .tool-activity-toggle, .tool-activity-heading").count(), 0);
    assert.match(await page.locator(".compact-process-toggle").innerText(), /执行 3 条命令/);
    assert.equal(await page.locator(".command-execution-card").count(), 3);
    assert.ok(await page.locator(".command-execution-toggle").first().evaluate(element =>
      Math.abs(element.getBoundingClientRect().left - document.querySelector(".thinking-block-trigger").getBoundingClientRect().left) <= 1));
    await screenshot("grouped");
    const processHeading = page.locator(".compact-process-toggle").first();
    assert.equal(await processHeading.getAttribute("aria-expanded"), "true");
    await processHeading.click();
    assert.equal(await processHeading.getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator(".command-execution-card, .thinking-block").count(), 0);
    assert.deepEqual(await page.locator(".compact-process-step-label").allInnerTexts(), commandLabels);
    assert.equal(await page.locator(".compact-process-step-detail, .compact-process-preview .command-summary-preview").count(), 0);
    assert.deepEqual(await page.locator(".compact-process-step-label").evaluateAll(labels => labels.map(label => label.title)), ["npm run test", "echo second", "echo third"]);
    assert.equal(await page.locator(".compact-process-step-status").count(), 3);
    await switchLocale(page, "en", page.locator(".compact-process-step-label"), "Run tests");
    const englishLabels = ["Run tests", "Run command", "Run command"];
    assert.deepEqual(await page.locator(".compact-process-step-label").allInnerTexts(), englishLabels);
    await processHeading.click();
    assert.deepEqual(await page.locator(".command-execution-card .chat-disclosure-label").allInnerTexts(), englishLabels);
    assert.equal(await page.locator(".command-summary-preview").nth(1).innerText(), "echo second");
    await switchLocale(page, "zh-CN", page.locator(".command-execution-card .chat-disclosure-label"), "检查第二条命令的输出");
    assert.deepEqual(await page.locator(".command-execution-card .chat-disclosure-label").allInnerTexts(), commandLabels);
    await processHeading.click();
    assert.equal(await page.locator('[data-process-join-after="true"]').count(), 0);
    await page.evaluate(() => window.advance());
    assert.equal(await processHeading.getAttribute("aria-expanded"), "false");
    await screenshot("group-collapsed");
    await processHeading.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".command-execution-card").length === 3);
    assert.equal(await processHeading.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(".command-execution-card").count(), 3);
    await processHeading.click();
    await page.evaluate(() => window.revealEntry("a2"));
    await page.waitForFunction(() => document.querySelectorAll(".command-execution-card").length === 3);
    assert.equal(await processHeading.getAttribute("aria-expanded"), "true");
    assert.ok(await page.locator('[data-chat-entry-id="a2"]').first().evaluate(element => {
      const view = document.querySelector("#scroll").getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    }), "search reveal scrolls the tool call into view");
    await page.locator(".command-execution-card .chat-disclosure-trigger").first().click();
    await page.locator(".cm-content").waitFor();
    assert.equal(await page.locator(".cm-content").evaluate(element => {
      const probe = document.createElement("span");
      probe.style.color = "var(--text)";
      element.append(probe);
      const matches = getComputedStyle(element).color === getComputedStyle(probe).color;
      probe.remove();
      return matches;
    }), true, "expanded process output uses primary text color for readability");
    const card = page.locator(".command-execution-card.is-expanded").first();
    const diagnosticsToggle = card.getByRole("button", {name:"诊断信息", exact:true});
    assert.equal(await diagnosticsToggle.getAttribute("aria-expanded"), "false");
    await diagnosticsToggle.click();
    await card.locator(".command-diagnostics").waitFor();
    assert.equal(await diagnosticsToggle.getAttribute("aria-controls"), await card.locator(".command-diagnostics").getAttribute("id"));
    assert.ok(await card.evaluate(element => {
      const toolbars = [...element.querySelectorAll(".command-section-toolbar")];
      const titles = toolbars.map(toolbar => toolbar.querySelector(".command-section-label"));
      const bodies = [element.querySelector(".command-source-section pre"), element.querySelector(".cm-content"), element.querySelector(".command-diagnostics")];
      const reference = getComputedStyle(bodies[0]);
      return toolbars.length === 3 && toolbars.every(toolbar => toolbar.getBoundingClientRect().height === 36)
        && titles.every(title => Math.abs(title.getBoundingClientRect().left - titles[0].getBoundingClientRect().left) < 1
          && getComputedStyle(title).fontSize === getComputedStyle(titles[0]).fontSize)
        && bodies.every(body => {const style=getComputedStyle(body);return style.fontFamily===reference.fontFamily && style.fontSize===reference.fontSize && style.lineHeight===reference.lineHeight;})
        && reference.fontFamily.includes("Consolas")
        && getComputedStyle(element.querySelector(".command-section-toggle")).borderRadius === "0px";
    }), "all three sections share aligned titles, toolbar heights and code typography without an inner rounded card");
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {configurable:true,value:{writeText:async text => {window.copiedText=text;}}}));
    for (const [section, label, content] of [
      [".command-source-section", "复制完整命令", ".command-source-section pre"],
      [".command-output-section", "复制输出", ".cm-content"],
      [".command-diagnostics-section", "复制诊断信息", ".command-diagnostics"],
    ]) {
      const expected = (await card.locator(content).innerText()).replace(/\r\n/g, "\n");
      await card.locator(section).getByRole("button", {name:label,exact:true}).click();
      assert.equal((await page.evaluate(() => window.copiedText)).replace(/\r\n/g, "\n"), expected);
    }
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
      assert.ok(await card.evaluate(element => {
        const style = getComputedStyle(element);
        const source = getComputedStyle(element.querySelector(".command-source-section"));
        const output = getComputedStyle(element.querySelector(".command-output-section"));
        return style.borderTopWidth === "1px" && style.backgroundColor !== "rgba(0, 0, 0, 0)"
          && source.backgroundColor !== output.backgroundColor && source.borderBottomWidth === "1px";
      }), "expanded card separates command and output in either theme");
      await screenshot(dark ? "command-dark" : "command-light");
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await diagnosticsToggle.click();
    await diagnosticsToggle.press("Enter");
    assert.equal(await diagnosticsToggle.getAttribute("aria-expanded"), "true");
    await diagnosticsToggle.press("Enter");
    assert.ok(await card.locator(".cm-scroller").evaluate(element => element.clientHeight < 200), "short logs fit their contents");
    assert.equal(await card.locator(".command-output-expand").count(), 0);
    await page.evaluate(() => window.setLog(Array.from({length:80}, (_,i) => `output line ${i+1}`).join("\n")));
    await card.getByRole("button", {name:"展开当前输出",exact:true}).waitFor();
    assert.equal(await card.locator(".command-output-section > .command-section-toolbar .command-output-expand").count(), 1, "output expansion lives alongside the other toolbar actions");
    assert.ok(await card.locator(".cm-scroller").evaluate(element => element.clientHeight <= 320 && element.scrollHeight > element.clientHeight));
    await card.getByRole("button", {name:"展开当前输出",exact:true}).click();
    await page.waitForFunction(() => document.querySelector(".cm-scroller")?.clientHeight > 1000);
    assert.match(await card.locator(".cm-content").innerText(), /output line 80/);
    await card.getByRole("button", {name:"收起输出",exact:true}).click();
    await page.waitForFunction(() => document.querySelector(".cm-scroller")?.clientHeight <= 320);
    await card.getByRole("button", {name:"搜索输出",exact:true}).click();
    await card.locator(".cm-search input[name=search]").fill("output line 70");
    await card.locator(".cm-search input[name=search]").dispatchEvent("change");
    await card.locator(".cm-search input[name=search]").press("Enter");
    await card.locator(".cm-searchMatch-selected").waitFor();
    await card.locator(".cm-search input[name=search]").press("Escape");
    await card.getByRole("button", {name:"关闭自动换行",exact:true}).click();
    await card.getByRole("button", {name:"开启自动换行",exact:true}).click();
    await card.getByRole("button", {name:"跳到输出末尾",exact:true}).click();
    await page.waitForFunction(() => {const el=document.querySelector(".cm-scroller");return el.scrollHeight-el.scrollTop-el.clientHeight<8;});
    await page.setViewportSize({width:390,height:844});
    await card.locator(".command-source-section").scrollIntoViewIfNeeded();
    assert.ok(await card.locator(".command-cwd").isVisible(), "working directory stays available on narrow screens");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await screenshot("command-mobile");
    await page.setViewportSize({width:1200,height:900});
    await page.evaluate(() => window.advance());
    await page.waitForFunction(() => !document.querySelector(".command-output-expand"));
    await screenshot("running");
    await page.evaluate(() => window.advance());
    await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent.includes("five"));
    assert.match(await page.locator(".cm-content").innerText(), /four\nfive/);
    await page.evaluate(() => window.advanceAgain());
    await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent.includes("six"));
    await page.locator(".command-execution-card .chat-disclosure-trigger").first().click();
    const beforePreview = page.locator(".compact-process-toggle");
    if (await beforePreview.getAttribute("aria-expanded") === "true") await beforePreview.click();
    await page.locator(".compact-process-preview").waitFor();
    assert.equal(await page.locator(".compact-command-tail, .command-output-section").count(), 0);
    const inspectedCommand = (await page.locator(".compact-process-preview .compact-process-step").filter({ has: page.locator(".compact-command-expand") }).first().locator(".compact-process-step-label").getAttribute("title")).replace(/\s+/g, " ").trim();
    await page.locator(".compact-process-preview .compact-command-expand").first().click();
    await page.locator(".command-execution-card.is-expanded .cm-content").waitFor();
    assert.equal((await page.locator(".command-execution-card.is-expanded .command-summary-preview").innerText()).replace(/\s+/g, " ").trim(), inspectedCommand);
    assert.match(await page.locator(".command-execution-card.is-expanded .cm-content").innerText(), /six/);
    assert.equal(await page.locator(".compact-process-detail .message-response-meta").count(), 0);
    await page.evaluate(() => window.finish());
    await page.locator(".markdown-assistant-message h2").waitFor();
    assert.equal(await page.locator(".markdown-assistant-message h2").evaluate(element => {
      const probe = document.createElement("span");
      probe.style.color = "var(--text-muted)";
      element.append(probe);
      const differs = getComputedStyle(element).color !== getComputedStyle(probe).color;
      probe.remove();
      return differs;
    }), true, "final answer keeps its primary text color");
    assert.equal(await page.locator(".message-row-assistant .message-response-meta").count(), 1);
    const settledHeading = page.locator(".compact-process-toggle");
    assert.equal(await settledHeading.getAttribute("aria-expanded"), "true", "opening the log manually survives settlement");
    await page.locator(".command-execution-card").first().waitFor();
    await screenshot("expanded");
    await page.locator(".compact-process-toggle").click();
    assert.equal(await page.locator(".command-execution-card").count(), 0);
    assert.match(await page.locator(".markdown-assistant-message").innerText(), /已修复 Shell/);
    await screenshot("completed");
    await page.reload();
    await page.locator(".compact-process-toggle").waitFor();
    assert.equal(await page.locator(".compact-process-group").count(), 1);
    const second = await context.newPage();
    await second.goto("http://compact.test/");
    await second.locator(".compact-process-group").waitFor();
    await second.evaluate(() => window.think());
    await second.getByText("正在流式生成的正式回复", { exact: true }).waitFor();
    assert.equal(await second.locator(".compact-process-group").count(), 1);
    await second.evaluate(() => window.finish());
    await second.locator(".markdown-assistant-message h2").waitFor();
    assert.equal(await second.locator(".compact-process-toggle").getAttribute("aria-expanded"), "false");
    await second.evaluate(() => window.next());
    await second.getByText("下一轮输入", { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await second.locator(".compact-process-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(await second.getByText("正在流式生成的正式回复", { exact: true }).count(), 0);
    await page.evaluate(() => window.waitForUser());
    await page.getByText("请完成登录", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "我已完成，继续" }).count(), 0);
    assert.equal(await page.locator(".browser-user-wait").getByRole("button", { name: "取消" }).count(), 1);
    assert.equal(await page.locator(".compact-process-toggle").getAttribute("aria-expanded"), "true");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await screenshot("mobile-attention");
    // An untouched successful group folds; manual choices and unresolved work remain visible.
    for (const scenario of ["success", "manual-open", "manual-closed", "log-open", "failed", "attention"]) {
      const check = await context.newPage();
      check.on("pageerror", error => errors.push(error.message));
      await check.goto("http://compact.test/");
      const heading = check.locator(".compact-process-toggle").first();
      await heading.waitFor();
      if (scenario.startsWith("manual")) {
        await heading.click();
        if (scenario === "manual-open") await heading.click();
      }
      if (scenario === "log-open") await check.locator(".command-execution-toggle").first().click();
      if (scenario === "failed") await heading.click();
      await check.evaluate(scenario => {
        if (scenario === "attention") window.waitForUser();
        if (scenario === "failed") window.fail(); else window.finish();
      }, scenario);
      await check.locator(".markdown-assistant-message h2").waitFor();
      const shouldExpand = ["manual-open", "log-open"].includes(scenario);
      assert.equal(await heading.getAttribute("aria-expanded"), String(shouldExpand), scenario);
      assert.equal(await check.locator(".command-execution-card").count(), shouldExpand ? 3 : 0, scenario);
      if (scenario === "failed") {
        assert.match(await heading.innerText(), /需要关注/);
        assert.match(await heading.innerText(), /1 个报错/);
        await heading.click();
        const failedCard = check.locator(".command-execution-toggle").first();
        assert.equal(await failedCard.getAttribute("aria-expanded"), "false");
        assert.match(await failedCard.innerText(), /失败/);
        assert.equal(await check.locator(".cm-content").count(), 0);
        assert.equal(await check.locator(".command-execution-toggle").nth(1).getAttribute("aria-expanded"), "false");
        await failedCard.click();
        await check.locator(".command-execution-card.is-expanded .cm-content").waitFor();
      }
      if (scenario === "success") {
        assert.match(await heading.innerText(), /处理结束.*思考 1 段.*执行 3 条命令/s);
        // The actual chat pane is a query container, independent of the viewport.
        await check.locator('#root').evaluate(root => root.style.containerType = 'inline-size');
        for (const [width, paneWidth] of [[1200, null], [640, null], [390, null], [1200, 420], [1200, 320]]) {
          await check.setViewportSize({ width, height: 900 });
          await check.locator('#root').evaluate((root, paneWidth) => {
            if (paneWidth) root.style.width = `${paneWidth}px`; else root.style.removeProperty('width');
          }, paneWidth);
          for (const size of [14, 16, 18]) {
            await check.evaluate(size => document.documentElement.style.setProperty('--ui-font-size', `${size}px`), size);
            const row = await heading.evaluate(el => {
              const children = [...el.children].map(child => {
                const box = child.getBoundingClientRect();
                return { center: box.y + box.height / 2, height: box.height, width: box.width };
              });
              return { children, height: el.getBoundingClientRect().height };
            });
            assert.ok(row.children.every(child => child.width > 0), 'arrow, activity icon, title, counts and elapsed time each keep a column');
            const centers = row.children.map(child => child.center);
            assert.ok(Math.max(...centers) - Math.min(...centers) <= 1, `${width}px viewport/${paneWidth ?? 'auto'}px pane/${size}px process row shares one center line: ${JSON.stringify(row)}`);
            assert.ok(row.height <= 40, 'long counters truncate within the row instead of pushing elapsed time onto a second line');
          }
        }
        await check.setViewportSize({ width: 1200, height: 900 });
        await check.locator('#root').evaluate(root => { root.style.removeProperty('container-type'); root.style.removeProperty('width'); });
        await check.evaluate(() => document.documentElement.style.removeProperty('--ui-font-size'));
        if (process.env.PIORA_COMPACT_SCREENSHOTS) await check.screenshot({ path: path.join(repo, "test-results", "compact-process", "auto-completed.png") });
      }
      if (scenario === "attention") {
        assert.match(await heading.innerText(), /需要关注.*思考 1 段/s);
        for (const size of [14, 16, 18]) {
          await check.evaluate(size => document.documentElement.style.setProperty("--ui-font-size", size + "px"), size);
          const geometry = await heading.evaluate(el => {
            const metrics = selector => {
              const node = el.querySelector(selector), range = document.createRange(); range.selectNodeContents(node);
              const rect = range.getBoundingClientRect(), style = getComputedStyle(node);
              return { y: rect.y, height: rect.height, font: style.fontFamily, size: style.fontSize, line: style.lineHeight };
            };
            return { label: metrics(".chat-disclosure-label"), count: metrics(".chat-disclosure-description") };
          });
          assert.equal(geometry.label.font, geometry.count.font);
          assert.equal(geometry.label.size, geometry.count.size);
          assert.equal(geometry.label.line, geometry.count.line);
          assert.ok(Math.abs(geometry.label.y - geometry.count.y) <= 1, `${size}px process baseline: ${JSON.stringify(geometry)}`);
        }
      }
      await check.evaluate(() => window.next());
      await check.getByText("下一轮输入", { exact: true }).filter({ visible: true }).waitFor();
      const keepOpen = ["manual-open", "log-open", "failed"].includes(scenario);
      assert.equal(await heading.getAttribute("aria-expanded"), String(keepOpen), scenario + " after next input");
      assert.equal(await check.locator(".command-execution-card").count(), keepOpen ? 3 : 0);
      await check.close();
    }
    const activitiesPage = await context.newPage();
    activitiesPage.on("pageerror", error => errors.push(error.message));
    await activitiesPage.goto("http://compact.test/");
    await activitiesPage.evaluate(() => window.activities());
    await activitiesPage.locator('.compact-process-toggle[aria-expanded="false"]').click();
    await activitiesPage.locator(".tool-call-card").first().waitFor();
    assert.equal(await activitiesPage.locator("[data-tool-activity], .tool-activity-toggle").count(), 0);
    assert.equal(await activitiesPage.locator(".tool-call-card").count(), 4);
    assert.equal(await activitiesPage.locator(".file-change-card").count(), 1);
    assert.equal(await activitiesPage.locator(".command-execution-card").count(), 1);
    const activitySummary = await activitiesPage.locator(".compact-process-toggle").innerText();
    assert.match(activitySummary, /读取 1 次/);
    assert.match(activitySummary, /搜索 3 次/);
    assert.match(activitySummary, /修改 1 次/);
    assert.match(activitySummary, /执行 1 条命令/);
    assert.equal(await activitiesPage.locator(".command-execution-toggle .chat-disclosure-label").innerText(),"读取 project-overview.md","PowerShell reads use a file-specific title inside a command card");
    const fileCards=activitiesPage.locator('.tool-call-card');
    await fileCards.nth(0).locator('.tool-call-toggle').click();
    const readCard=activitiesPage.locator('[data-file-result="read"]');
    assert.equal(await readCard.locator('.file-tool-line').count(),8);
    assert.equal(await readCard.locator('.file-tool-line-number').first().innerText(),"10");
    assert.equal(await readCard.locator('.file-tool-line-number').last().innerText(),"29");
    assert.match(await readCard.locator('.file-tool-notice').innerText(),/7 more lines/);
    await readCard.getByRole('button',{name:'显示其余 12 行'}).click();
    assert.equal(await readCard.locator('.file-tool-line').count(),20);
    await readCard.getByRole('button',{name:'README.md',exact:true}).click();
    assert.equal(await activitiesPage.evaluate(()=>window.openedFile),"Z:/workspace/CreateMyCard/README.md");
    await readCard.getByRole('button',{name:'收起内容',exact:true}).click();
    if (process.env.PIORA_COMPACT_SCREENSHOTS) await activitiesPage.screenshot({path:path.join(repo,"test-results","compact-process","file-read.png")});
    await activitiesPage.setViewportSize({width:390,height:844});
    assert.ok(await activitiesPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),"long source lines scroll inside the file card on mobile");
    assert.ok(await readCard.locator('.file-tool-lines').evaluate(element=>element.scrollWidth > element.clientWidth));
    await activitiesPage.setViewportSize({width:1200,height:900});
    await fileCards.nth(1).locator('.tool-call-toggle').click();
    const directoryCard=activitiesPage.locator('[data-file-result="ls"]');
    assert.equal(await directoryCard.getByRole('button').count(),1,"directories are labelled, only files open in the file viewer");
    await directoryCard.getByRole('button',{name:'main.ts',exact:true}).click();
    assert.equal(await activitiesPage.evaluate(()=>window.openedFile),"Z:/workspace/CreateMyCard/src/main.ts");
    await fileCards.nth(2).locator('.tool-call-toggle').click();
    const searchCard=activitiesPage.locator('[data-file-result="grep"]');
    assert.equal(await searchCard.locator('.file-tool-search-group').count(),2);
    assert.equal(await searchCard.locator('.is-match').count(),2);
    await searchCard.getByRole('button',{name:'src/main.ts',exact:true}).click();
    assert.equal(await activitiesPage.evaluate(()=>window.openedFile),"Z:/workspace/CreateMyCard/src/main.ts");
    await fileCards.nth(3).locator('.tool-call-toggle').click();
    await activitiesPage.locator('[data-file-result="find"]').getByRole('button',{name:'guide.md',exact:true}).click();
    assert.equal(await activitiesPage.evaluate(()=>window.openedFile),"Z:/workspace/CreateMyCard/docs/guide.md");
    if (process.env.PIORA_COMPACT_SCREENSHOTS) await activitiesPage.screenshot({path:path.join(repo,"test-results","compact-process","file-results.png")});
    for (let i=0;i<4;i++) await fileCards.nth(i).locator('.tool-call-toggle').click();
    const preview = activitiesPage.locator('.command-summary-preview');
    const commandLabel = activitiesPage.locator(".command-execution-toggle .chat-disclosure-label");
    const powershell = await preview.textContent();
    await activitiesPage.evaluate(cmd => window.activities(cmd, "Review the project overview"), powershell);
    await switchLocale(activitiesPage, "en", commandLabel, "Review the project overview", page);
    assert.equal(await commandLabel.innerText(), "Review the project overview");
    await switchLocale(activitiesPage, "zh-CN", commandLabel, "读取 project-overview.md", page);
    assert.equal(await commandLabel.innerText(), "读取 project-overview.md");
    assert.equal(await preview.textContent(), powershell);
    // The file-specific title and full PowerShell path now share the same line.
    assert.ok(await preview.evaluate(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth &&
      getComputedStyle(element).textOverflow === "ellipsis"), "the path is clipped in the default 760px column");
    const wideChat = await activitiesPage.addStyleTag({content: "main, .chat-column { --chat-column-width: 100%; max-width: none; }"});
    assert.ok(await preview.evaluate(element => element.clientWidth > 0 && element.scrollWidth <= element.clientWidth + 1),
      "a command that fits the row is not prematurely clipped");
    await wideChat.evaluate(style => style.remove());
    if (process.env.PIORA_COMPACT_SCREENSHOTS) await activitiesPage.screenshot({path:path.join(repo,"test-results","compact-process","activity-types.png")});
    const longCommand = "Get-Content Z:/workspace/" + "long-directory/".repeat(25) + "README.md";
    await activitiesPage.evaluate(command => window.activities(command),longCommand);
    await activitiesPage.waitForFunction(command => document.querySelector('.command-summary-preview')?.textContent === command,longCommand);
    const widths=[];
    for (const width of [1200,700]) {
      await activitiesPage.setViewportSize({width,height:900});
      const metrics=await preview.evaluate(element => {
        const row = element.closest("button");
        const title = row.querySelector(".chat-disclosure-label");
        const status = row.querySelector(".chat-disclosure-meta");
        return {
          width:element.getBoundingClientRect().width, available:element.parentElement.getBoundingClientRect().width,
          clipped:element.scrollWidth > element.clientWidth, ellipsis:getComputedStyle(element).textOverflow,
          fullTitle:title.scrollWidth <= title.clientWidth + 1,
          sameLine:Math.abs(element.getBoundingClientRect().top - title.getBoundingClientRect().top) < 1,
          statusInside:status.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1,
        };
      });
      assert.ok(metrics.fullTitle && metrics.sameLine,"long commands leave a short intent intact on the same line");
      assert.ok(Math.abs(metrics.width-metrics.available)<1,"long commands use all available description space");
      assert.ok(metrics.clipped && metrics.ellipsis === "ellipsis","only overflowing commands get an ellipsis");
      assert.ok(metrics.statusInside,"execution status remains inside the row");
      assert.equal(await preview.getAttribute('title'),longCommand,"the tooltip preserves the complete command");
      widths.push(metrics.width);
      assert.ok(await activitiesPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    assert.ok(widths[0]>widths[1],"preview width follows the available window width");
    await activitiesPage.setViewportSize({width:1200,height:900});
    const purpose = "核对项目文档中的测试步骤和构建说明";
    await activitiesPage.evaluate(([cmd, title]) => window.activities(cmd, title), [longCommand, purpose]);
    await activitiesPage.locator(".command-execution-toggle").getByText(purpose, { exact: true }).waitFor();
    assert.ok(await commandLabel.evaluate(label => label.scrollWidth <= label.clientWidth + 1));
    if (process.env.PIORA_COMPACT_SCREENSHOTS) {
      await activitiesPage.mouse.move(0, 0);
      for (const [width, name] of [[1200, "intent-first"], [320, "intent-narrow"]]) {
        await activitiesPage.setViewportSize({ width, height: 900 });
        await activitiesPage.locator(".chat-column").screenshot({
          path: path.join(repo, "test-results", "compact-process", name + ".png"),
        });
      }
      await activitiesPage.setViewportSize({ width: 1200, height: 900 });
    }
    await activitiesPage.locator("#root").evaluate(root => root.style.containerType = "inline-size");
    const intent = "检查项目的附件目录是否包含本次任务需要使用的全部文档和待解压的资源包";
    for (const command of ["ls", longCommand]) {
      await activitiesPage.locator("#root").evaluate(root => root.style.removeProperty("width"));
      await activitiesPage.evaluate(([cmd, title]) => window.activities(cmd, title), [command, intent]);
      await activitiesPage.waitForFunction(([cmd, title]) => document.querySelector('.command-summary-preview')?.textContent === cmd &&
        document.querySelector(".command-execution-toggle .chat-disclosure-label")?.textContent === title, [command, intent]);
      assert.ok(await commandLabel.evaluate(title => title.clientWidth > title.parentElement.clientWidth / 2 &&
        title.scrollWidth <= title.clientWidth + 1), "the intent can use more than half the caption without being clipped");
      for (const width of [420, 320]) {
        await activitiesPage.locator("#root").evaluate((root, width) => root.style.width = width + "px", width);
        assert.equal(await activitiesPage.locator(".command-execution-toggle .chat-disclosure-label").getAttribute("title"), intent);
        assert.equal(await preview.getAttribute("title"), command);
        assert.ok(await preview.evaluate(element => {
          const row = element.closest("button");
          const title = row.querySelector(".chat-disclosure-label");
          const status = row.querySelector(".chat-disclosure-meta");
          return title.clientWidth > 0 && status.clientWidth > 0 && getComputedStyle(element).display === "none" &&
            title.clientWidth === title.parentElement.clientWidth && title.scrollWidth > title.clientWidth &&
            getComputedStyle(title).textOverflow === "ellipsis" &&
            status.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 &&
            title.getBoundingClientRect().right <= status.getBoundingClientRect().left &&
            Math.abs(title.getBoundingClientRect().top - status.getBoundingClientRect().top) < 1;
        }), "a narrow pane uses all space before the status for the intent, hiding the command first");
      }
    }
    await activitiesPage.locator("#root").evaluate(root => {
      root.style.removeProperty("width");
      root.style.removeProperty("container-type");
    });
    await activitiesPage.setViewportSize({width:390,height:844});
    assert.ok(await activitiesPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const commandToggle = activitiesPage.locator(".command-execution-toggle");
    await commandToggle.click();
    assert.equal(await activitiesPage.locator(".command-source-section pre").textContent(), longCommand);
    await commandToggle.click();
    await activitiesPage.evaluate(cmd => window.activities(cmd, "读取文档"), longCommand);
    await commandToggle.getByText("读取文档", { exact: true }).waitFor();
    assert.ok(await preview.evaluate(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth &&
      Math.abs(element.getBoundingClientRect().top - element.closest("button").querySelector(".chat-disclosure-label").getBoundingClientRect().top) < 1),
      "a narrow viewport still shows the command on the same line when the intent leaves room");
    await activitiesPage.close();
    const mixed = await context.newPage();
    mixed.on("pageerror", error => errors.push(error.message));
    await mixed.goto("http://compact.test/");
    await mixed.evaluate(() => window.mix());
    await mixed.locator('.compact-process-toggle[aria-expanded="false"]').click();
    await mixed.getByText("先说明计划", {exact:true}).waitFor();
    for (const width of [1200, 390]) {
      await mixed.setViewportSize({ width, height: 900 });
      // Resize changes the virtualized layout; measure after its animation-frame commit.
      await mixed.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await mixed.getByText("先说明计划", {exact:true}).waitFor({state:"visible"});
      const textBounds = await mixed.getByText("先说明计划", {exact:true}).boundingBox();
      assert.ok(textBounds);
      const alignment = await mixed.evaluate(edge => {
        return [...document.querySelectorAll(".compact-process-detail")].map(element => ({
          left: element.getBoundingClientRect().left,
          edge,
          border: getComputedStyle(element).borderLeftWidth,
          inset: parseFloat(getComputedStyle(element).paddingLeft) + parseFloat(getComputedStyle(element).borderLeftWidth),
        }));
      }, textBounds.x);
      assert.ok(alignment.length > 0);
      for (const row of alignment) {
        assert.equal(row.border, "1px");
        assert.ok(Math.abs(row.left + row.inset - row.edge) <= 1, `process content aligns behind its rail at ${width}px: ${JSON.stringify(row)}`);
      }
    }
    await mixed.setViewportSize({ width: 1200, height: 900 });
    const mixedHeading = mixed.locator(".compact-process-toggle");
    await mixed.locator(".thinking-block-trigger").click();
    await mixed.getByText("历史完整思考内容", {exact:true}).waitFor().catch(async error => {
      await mkdir(path.join(repo, '.verification/compact-process'), { recursive: true });
      await mixed.screenshot({ path: path.join(repo, '.verification/compact-process/deferred-failure.png') });
      throw new Error(`${error.message}; expanded=${await mixed.locator('.thinking-block-trigger').getAttribute('aria-expanded')}; requests=${JSON.stringify(thinkingRequests)}; errors=${errors.join('; ')}; visible=${(await mixed.locator('body').innerText()).slice(0, 1800)}`);
    });
    assert.equal(new URL(thinkingRequests.at(-1)).searchParams.get("blockIndex"), "3");
    const toggleAtReadingPosition = async (partiallyClipped) => {
      await mixedHeading.evaluate((element, partiallyClipped) => {
        const scroller = document.querySelector("#scroll");
        scroller.scrollTop = partiallyClipped
          ? scroller.scrollTop + element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 8
          : 20;
        window.disclosureAnchor = null;
        // Playwright can scroll a partly clipped button into view before it
        // clicks. Measure at the actual click, before React handles the event.
        element.addEventListener("click", () => {
          const anchor = window.disclosureAnchor = { top: element.getBoundingClientRect().top, samples: [] };
          const sample = () => {
            anchor.samples.push(element.getBoundingClientRect().top);
            if (anchor.samples.length < 6) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        }, { capture: true, once: true });
      }, partiallyClipped);
      await mixedHeading.click();
      await mixed.waitForFunction(() => window.disclosureAnchor?.samples.length === 6);
      const anchor = await mixed.evaluate(() => window.disclosureAnchor);
      for (const top of anchor.samples) assert.ok(Math.abs(top - anchor.top) < 1,
        `disclosure moved after click: ${JSON.stringify({ partiallyClipped, ...anchor })}`);
    };
    // Exercise normal and auto-scrolled clicks, in both directions. Checking
    // every frame also catches late virtual-row measurements moving the title.
    for (const partiallyClipped of [false, true]) {
      await toggleAtReadingPosition(partiallyClipped);
      assert.equal(await mixedHeading.getAttribute("aria-expanded"), "false");
      await toggleAtReadingPosition(partiallyClipped);
      assert.equal(await mixedHeading.getAttribute("aria-expanded"), "true");
    }
    await toggleAtReadingPosition(false);
    assert.equal(await mixed.locator(".thinking-block-trigger, .command-execution-card").count(), 0);
    for (const text of ["先说明计划", "中途说明", "最后的说明"]) assert.equal(await mixed.getByText(text, {exact:true}).count(), 0);
    assert.equal(await mixed.getByText(/段落 0：用于验证/).count(), 1);
    await mixed.evaluate(() => window.revealEntry("mixed"));
    await mixed.locator(".thinking-block-trigger").waitFor();
    assert.equal(await mixedHeading.getAttribute("aria-expanded"), "true");
    await mixed.close();
    assert.deepEqual(errors, []);
    t.diagnostic("Verified production compact behavior, contiguous shell steps, opt-in live output, manual disclosure, scroll anchors and user handoff.");
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-compact-process-"));
    await rm(directory, { recursive: true, force: true });
  }
});
