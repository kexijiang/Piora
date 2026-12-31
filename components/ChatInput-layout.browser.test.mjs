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

async function verifyModelProviderChoices(page, trigger, locale) {
  const panel = page.locator(".model-settings-popover");
  const modelTab = panel.getByRole("button", { name: locale === "zh-CN" ? "模型" : "Model", exact: true });
  const reasoningTab = panel.getByRole("button", { name: locale === "zh-CN" ? "推理强度" : "Reasoning effort", exact: true });
  const group = provider => panel.getByRole("menuitem", { name: provider, exact: true });
  const deepseek = group("deepseek");
  const alpha = group("alpha-channel");
  const beta = group("beta-channel");
  const choices = panel.getByRole("menuitemradio");
  const search = panel.locator(".model-settings-search input");
  const focused = locator => locator.evaluate(element => document.activeElement === element);

  assert.equal(await trigger.getAttribute("title"), null, "the open picker suppresses the trigger tooltip");
  assert.equal(await modelTab.getAttribute("aria-pressed"), "true");
  await reasoningTab.hover();
  assert.equal(await modelTab.getAttribute("aria-pressed"), "true", "hover keeps the model list open");
  await reasoningTab.click();
  assert.equal(await reasoningTab.getAttribute("aria-pressed"), "true");
  await panel.locator(".model-settings-reasoning-choice").first().waitFor();
  await modelTab.click();

  assert.equal(await deepseek.count(), 1, "each provider has an interactive heading");
  assert.equal(await deepseek.getAttribute("aria-expanded"), "false");
  assert.equal(await deepseek.getAttribute("aria-current"), "true");
  assert.equal(await alpha.getAttribute("aria-expanded"), "false");
  assert.equal(await beta.getAttribute("aria-expanded"), "false");
  assert.equal(await choices.count(), 0, "all providers are collapsed by default");

  await deepseek.click();
  assert.equal(await deepseek.getAttribute("aria-expanded"), "true");
  assert.equal(await choices.count(), 1, "expanding the current provider reveals its models");
  assert.equal(await choices.first().getAttribute("aria-checked"), "true");
  assert.equal(await panel.locator(".model-settings-choice .model-default-badge").count(), 0, "model choices also omit the redundant badge");

  await alpha.click();
  assert.equal(await choices.count(), 17, "multiple providers can be open together");
  await deepseek.focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(choices.first()), true);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(deepseek), true);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await deepseek.getAttribute("aria-expanded"), "false");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(alpha), true, "arrow navigation skips collapsed models");
  await beta.press("ArrowRight");
  assert.equal(await beta.getAttribute("aria-expanded"), "true");
  await beta.press("ArrowLeft");
  assert.equal(await beta.getAttribute("aria-expanded"), "false");

  await search.fill("maas-");
  assert.equal(await choices.count(), 20);
  assert.equal(await choices.first().innerText(), "Gateway alias", "user-facing names are preserved");
  const last = choices.last();
  await last.scrollIntoViewIfNeeded();
  assert.equal(await last.innerText(), "glm-5.4-deployment-20");
  assert.equal(await last.getAttribute("title"), "maas-glm-5.4-deployment-20-codeagent");
  const view = panel.locator(".model-settings-subview");
  const bounds = await view.boundingBox();
  const lastBounds = await last.boundingBox();
  assert.ok(lastBounds.y >= bounds.y && lastBounds.y + lastBounds.height <= bounds.y + bounds.height + 1);
  assert.equal(await view.evaluate(el => getComputedStyle(el).scrollbarGutter), "stable");
  if (process.env.PIORA_MODEL_SCREENSHOT_DIR) {
    await mkdir(process.env.PIORA_MODEL_SCREENSHOT_DIR, { recursive: true });
    await panel.screenshot({ path: path.join(process.env.PIORA_MODEL_SCREENSHOT_DIR, "picker-" + locale + ".png") });
  }

  await search.fill("BETA-CHANNEL");
  assert.equal(await choices.count(), 16, "searching a collapsed provider displays all its matching models");
  await search.fill("Beacon 7");
  assert.equal(await choices.count(), 1);
  assert.match(await choices.first().textContent(), /Beacon 7/);
  await search.fill("no such model");
  assert.equal(await choices.count(), 0);
  await search.fill("");
  assert.equal(await alpha.getAttribute("aria-expanded"), "true");
  assert.equal(await beta.getAttribute("aria-expanded"), "false");
  assert.equal(await deepseek.getAttribute("aria-expanded"), "false");
  assert.equal(await choices.count(), 16, "clearing search restores the browsing state");

  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await focused(trigger), true);
  await page.keyboard.press("Enter");
  await search.waitFor();
  assert.equal(await focused(search), true);
  assert.equal(await alpha.getAttribute("aria-expanded"), "true");
  assert.equal(await deepseek.getAttribute("aria-expanded"), "false", "reopening remembers provider expansion preferences");

  await search.fill("Beacon 7");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(choices.first()), true);
  await page.keyboard.press("Enter");
  await panel.waitFor({ state: "hidden" });
  await trigger.getByText("Beacon 7", { exact: true }).waitFor();
}

async function verifyNewlineScroll(page, editor) {
  const text = Array.from({ length: 32 }, (_, index) => "line " + index).join("\n");
  const afterPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await editor.fill("");
  // Exercise the paste handler and insert its default plain-text payload
  // without accessing the host clipboard in developer or CI sessions.
  assert.equal(await editor.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    return element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text), true);
  await page.keyboard.insertText(text);
  await afterPaint();
  const state = () => editor.evaluate(element => ({
    height: element.clientHeight, scroll: element.scrollTop, total: element.scrollHeight,
    start: element.selectionStart, end: element.selectionEnd,
  }));
  const pasted = await state();
  assert.ok(pasted.total > pasted.height && pasted.start === text.length);
  for (let i = 1; i <= 2; i++) {
    await editor.press("Control+Enter");
    await afterPaint();
    assert.equal(await editor.inputValue(), text + "\n".repeat(i));
    const current = await state();
    assert.equal(current.start, text.length + i);
    assert.ok(current.total - current.height - current.scroll <= 1, "new last line is visible " + JSON.stringify(current));
  }
  await page.keyboard.insertText("end");
  await afterPaint();
  assert.ok((await editor.inputValue()).endsWith("\n\nend"));
  const middle = text.indexOf("line 20");
  await editor.evaluate((el, at) => { el.setSelectionRange(at, at + 7); el.scrollTop = 0; }, middle);
  await editor.press("Control+Enter");
  await afterPaint();
  const current = await state();
  assert.equal(current.start, middle + 1);
  assert.equal(current.end, current.start);
  assert.equal(await editor.inputValue(), text.replace("line 20", "\n") + "\n\nend");
  const visible = await editor.evaluate(el => {
    const style = getComputedStyle(el);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const line = (el.scrollHeight - padding) / el.value.split("\n").length;
    const bottom = 22 * line + parseFloat(style.paddingTop);
    return bottom <= el.scrollTop + el.clientHeight + 1 && bottom - line >= el.scrollTop - 1;
  });
  assert.ok(visible, "the replaced line is visible without jumping to the end " + JSON.stringify(current));
  await editor.fill("");
}

test("composer shrinks within a wide window and keeps menus and actions usable", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-composer-layout-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    // Load production CSS modules with isolated names, including their real styles.
    await writeFile(path.join(directory, "css.cjs"), `const postcss=require(${JSON.stringify(require.resolve("postcss"))});module.exports=function(source){
      const prefix=require("node:path").basename(this.resourcePath).replace(/[^a-zA-Z]/g,"")+"_";
      const names={};const root=postcss.parse(source);root.walkRules(rule=>{rule.selector=rule.selector.replace(/\\.([a-zA-Z_][\\w-]*)/g,(_,name)=>"."+(names[name]=prefix+name))});
      return "const s=document.createElement('style');s.textContent="+JSON.stringify(root.toString())+";document.head.append(s);export default "+JSON.stringify(names);
    }`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useState,useRef} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {ChatInput} from "@/components/ChatInput";
import {ShortcutSettings} from "@/components/ShortcutSettings";
import {RoomComposer} from "@/components/RoomComposer";
import {useSendShortcut} from "@/hooks/useSendShortcut";
import {NewSessionProjectPicker} from "@/components/NewSessionProjectPicker";
import {NewSessionContextChip} from "@/components/NewSessionLauncher";
import {AgentCommandError} from "@/lib/agent-client";
import {SystemPromptSelector} from "@/components/SystemPromptSelector";
import {ChatCommandCard,ChatCommandQueue} from "@/components/ChatCommandCard";
import {useResizablePanel} from "@/hooks/useResizablePanel";
import {createChatCommandCatalog} from "@/lib/chat-command-input";
const catalog=createChatCommandCatalog([{name:"workflow",source:"extension",description:"Start a workflow and continue until complete"}]);
const record={commandId:"sample-command",idempotencyKey:"sample",targetSessionId:"sample",acceptedAt:1792483200000,status:"completed",operation:{version:1,rawText:"/name 项目检查",catalogRevision:catalog.revision,command:catalog.commands.find(c=>c.name==="name"),arguments:"项目检查",phase:"settling",steps:[{id:"command",kind:"command",status:"completed",startedAt:1792483200000,completedAt:1792483200200}],result:{title:"chatCommands.renameCompleted",rename:{before:"新会话",after:"项目检查"}}}};
const fixtureModels=[{provider:"deepseek",id:"deepseek-v4.1-flash",name:"DeepSeek V4.1 Flash Very Long Model Name",isDefault:true},
  ...[["alpha-channel","Atlas"],["beta-channel","Beacon"]].flatMap(([provider,name])=>Array.from({length:16},(_,i)=>({provider,id:"fixture-"+(i+1),name:name+" "+(i+1)}))),
  ...Array.from({length:20},(_,i)=>{
    const id="maas-glm-5.4-deployment-"+(i+1)+"-codeagent";
    return {provider:"gateway",id,name:i===0?"Gateway alias":id};
  })];
function ResizableLauncher(){
  const panelRef=useRef(null),widthRef=useRef(820);
  const resize=useResizablePanel({ariaLabel:"Resize new chat",cssVariable:"--chat-column-width",defaultWidth:820,getCurrentWidth:()=>panelRef.current?.querySelector(".chat-column")?.getBoundingClientRect().width??820,getMaxWidth:()=>panelRef.current?.clientWidth-48,growthDirection:"left",dragScale:2,followDefaultWidth:true,proportional:true,minWidth:240,maxWidth:2000,panelRef,widthRef,storageKey:"fixture-chat-width"});
  return <section id="launcher" ref={panelRef} style={{position:"relative"}}><NewSessionProjectPicker activeCwd="/workspace/a-very-long-project-name-for-layout-checks" onLaunch={request=>{window.launched=true;window.launchRequest=request}}/><div {...resize.separatorProps} id="new-chat-resizer" style={{position:"absolute",left:0,top:80,width:12,height:400,touchAction:"none"}}/></section>;
}
function App(){
  const {shortcut,setShortcut}=useSendShortcut();window.setSendShortcut=setShortcut;
  const [model,setModel]=useState({provider:"deepseek",modelId:"deepseek-v4.1-flash"});
  const [busy,setBusy]=useState(false);window.setBusy=setBusy;
  const [channel,setChannel]=useState("main");window.setChannel=setChannel;
  const [stopping,setStopping]=useState(false);window.setStopping=setStopping;
  const [showChip,setShowChip]=useState(false);window.setShowChip=setShowChip;
  const [queued,setQueued]=useState([]);window.setQueued=setQueued;
  const [runtimeQueue,setRuntimeQueue]=useState(null);window.setRuntimeQueue=setRuntimeQueue;
  const [conversationWorkflowEnabled,setConversationWorkflowEnabled]=useState(false);window.setConversationWorkflowEnabled=setConversationWorkflowEnabled;
  const [workflowBusy,setWorkflowBusy]=useState(false);window.setWorkflowBusy=setWorkflowBusy;
  return <I18nProvider><main>
    <section id="command-results"><ChatCommandCard record={record} actions={{retry:async()=>{},restore:async()=>{},cancel:async()=>{},copy:async()=>{}}}/></section>
    <ResizableLauncher/>
    <section id="conversation"><ChatInput ref={value=>{window.composer=value}} onSend={(text,...args)=>{window.sent=true;window.submission={text,args};return true}} onAbort={()=>{window.stopped=true;setBusy(false)}}
      queueContent={<ChatCommandQueue records={queued} pendingMessages={runtimeQueue} onPendingAction={async(id,action)=>{window.pendingAction={id,action};if(window.failPendingAction)throw new Error("Pending action failed");setRuntimeQueue(current=>{const pendingInputs=current.pendingInputs.filter(item=>item.id!==id);return {pendingInputs,steering:pendingInputs.filter(item=>item.kind==="steer").map(item=>item.text),followUp:pendingInputs.filter(item=>item.kind==="followUp").map(item=>item.text)}})}} actions={{cancel:async record=>{window.cancelled=record.commandId;if(window.failQueueCancel)throw new Error("Queue cancellation failed");setQueued(current=>current.filter(item=>item.commandId!==record.commandId))},steer:async record=>{window.steered=record.commandId;setQueued(current=>current.filter(item=>item.commandId!==record.commandId))},edit:async record=>{window.editing=record.commandId;return record.preview},save:async(record,text)=>{if(window.failQueueEdit)throw new Error("Queue edit failed");window.edited={id:record.commandId,text};setQueued(current=>current.map(item=>item.commandId===record.commandId?{...item,preview:text}:item))},resume:async record=>{window.resumed=record.commandId;setQueued(current=>current.map(item=>item.commandId===record.commandId?{...item,queuePaused:false}:item))}}}/>}
      isStopping={stopping} variant={showChip?"launcher":"conversation"}
      commandCatalog={catalog} onLoadSlashCommands={()=>{}} onQueueInput={async(text,images,files,onDurable,options)=>{
        if(window.rejectSteer){onDurable("rejected-id");throw new AgentCommandError("Steer requires a running Session.",409,"STEER_REQUIRES_RUNNING_SESSION")}
        (window.queuedInputs??=[]).push({text,delivery:options?.delivery});window.lastQueuedOptions=options;return true}}
      surfacePlacement={channel==="side"?"side":"main"} onSteer={channel==="shell"?undefined:()=>true} onFollowUp={()=>true} isStreaming={busy} onModelChange={async(provider,modelId)=>{setModel({provider,modelId});return true}} onThinkingLevelChange={()=>{}}
      workflow={conversationWorkflowEnabled?{mode:'agent',turnBudget:10}:undefined} workflowBusy={workflowBusy}
      toolPermission={conversationWorkflowEnabled?{mode:'full',legacy:false}:undefined} onToolPermissionChange={conversationWorkflowEnabled?()=>{}:undefined}
      model={model} modelList={fixtureModels}
      thinkingLevel="high" extensionStatuses={[{key:"fixture",text:"Ready"}]}
      toolbarControl={conversationWorkflowEnabled?<SystemPromptSelector selection={{mode:"default"}} onChange={()=>{}}/>:undefined}
      contextControl={showChip?<NewSessionContextChip label="empty-project" title="C:/empty-project"/>:!conversationWorkflowEnabled?<SystemPromptSelector selection={{mode:"default"}} onChange={()=>{}}/>:undefined}/></section>
    <section id="room" data-send-shortcut={shortcut}><RoomComposer room={{id:"shortcut-room",members:Array.from({length:14},(_,i)=>({memberId:"m"+i,profile:{name:"Member "+i,role:"worker"},binding:{sessionId:"s"+i}})),coordination:{mode:"manual"}}} actorSessionId="actor" submissions={[]} onSubmit={async input=>{(window.roomInputs??=[]).push(input);return {...input,status:"delivered"}}/></section>
    <section id="shortcut-settings"><ShortcutSettings/></section>
  </main></I18nProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + await readFile(path.join(repo, "public/themes/codex-dream-skin/skin.css"), "utf8");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    for (const locale of ["zh-CN", "en"]) {
      const context = await browser.newContext({ locale, viewport: { width: 1440, height: 1100 } });
      const errors = [];
      const retiredRequests = [];
      let laboratoryEnabled = false;
      let approvalEnabled = false;
      const longBranch = "codex/workspace-visual-refinements-for-the-new-session-project-menu";
      let localBranch = longBranch;
      const localBranches = ["main", "feature/project-menu", longBranch];
      const branchUpdates = [];
      const worktreeRequests = [];
      await context.route("http://localhost:43191/**", async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/api/tool-permissions") { retiredRequests.push(route.request().method()); return route.fulfill({ json: { mode: "full" } }); }
        if (pathname === "/api/settings/tool-approval") return route.fulfill({ json: { enabled: approvalEnabled } });
        if (pathname === "/api/settings/laboratory") return route.fulfill({ json: { planGoalEnabled: laboratoryEnabled } });
        if (pathname === "/api/git/branches") {
          if (route.request().method() === "POST") {
            const update = route.request().postDataJSON();
            branchUpdates.push(update);
            if (update.create) localBranches.push(update.branch);
            localBranch = update.branch;
          }
          return route.fulfill({ json: { currentBranch: localBranch, branches: localBranches } });
        }
        if (pathname === "/api/worktrees" && route.request().method() === "POST") {
          const request = route.request().postDataJSON();
          worktreeRequests.push(request);
          if (worktreeRequests.length === 1) return route.fulfill({ status: 400, json: { error: "Fixture checkout failed" } });
          return route.fulfill({ json: { path: "/workspace/new-worktree", projectRoot: request.cwd } });
        }
        if (pathname === "/api/models") return route.fulfill({ json: { models: {}, modelList: [{ provider: "deepseek", id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash Very Long Model Name" }] } });
        if (pathname === "/api/system-prompt") return route.fulfill({ json: { selectorVisible: true, templates: [{ id: "long", name: "Very long system prompt template name", prompt: "Be helpful" }], defaultTemplateId: "long" } });
        if (pathname === "/api/chat-workspace" || pathname === "/api/cwd/validate") return route.fulfill({ json: { cwd: "/workspace/a-very-long-project-name-for-layout-checks", valid: true } });
        if (pathname.startsWith("/api/")) return route.fulfill({ json: { sessions: [], success: true } });
        if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}
          body{background:var(--bg);color:var(--text);font-family:var(--ui-font-family)}#root>main{padding:24px}#launcher,#conversation{width:900px;margin-bottom:32px}
          #shortcut-settings{height:360px}#launcher{height:650px}#conversation{padding-top:32px}#conversation>[data-composer-variant]{padding:0!important}
          </style><div id="root"></div><script src="/bundle.js"></script></html>` });
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.goto("http://localhost:43191/");
      await page.locator("#launcher .model-settings-trigger:not([data-permission-trigger])").waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('[aria-haspopup="listbox"]')].some(el => el.textContent.includes("Very long system")));
      assert.equal(await page.getByTestId("workflow-mode-toggle").count(), 0, "disabled laboratory modes do not add a launcher control");
      const column = page.locator("#launcher .chat-column");
      const initialWidth = await column.evaluate(el => el.getBoundingClientRect().width);
      const handle = await page.locator("#new-chat-resizer").boundingBox();
      await page.mouse.move(handle.x + 5, handle.y + 80);
      await page.mouse.down(); await page.mouse.move(handle.x + 65, handle.y + 80, { steps: 5 }); await page.mouse.up();
      const draggedWidth = await column.evaluate(el => el.getBoundingClientRect().width);
      assert.ok(initialWidth - draggedWidth >= 100, `new chat follows the drag: ${initialWidth} -> ${draggedWidth}`);
      await page.reload(); await page.locator("#launcher .model-settings-trigger").waitFor();
      assert.ok(Math.abs(await column.evaluate(el => el.getBoundingClientRect().width) - draggedWidth) < 2, "new-chat width survives reload");
      assert.equal(await page.locator('[data-testid="new-session-mark"]').count(), 0);
      assert.equal(await page.getByRole("heading", { name: locale === "zh-CN" ? "接下来想让 Piora 做什么？" : "What should Piora work on next?", exact: true }).count(), 1);
      // Select a real project so its production chip must also truncate.
      await page.locator('#launcher .chat-composer-topbar button').first().click();
      await page.getByRole("option").filter({ hasText: "a-very-long-project-name" }).click();
      for (const width of [900, 590, 480, 420, 320]) {
        await page.locator("#launcher, #conversation").evaluateAll((sections, width) => sections.forEach(section => { section.style.width = width + "px"; }), width);
        // Let container queries and React's resize handling settle.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        for (const id of ["launcher", "conversation"]) {
          const geometry = await page.locator(`#${id} .chat-composer-footer`).evaluate(footer => {
            const rect = footer.getBoundingClientRect();
            const children = [...footer.children].filter(el => el.getBoundingClientRect().width > 0);
            const bounds = children.map(el => { const box = el.getBoundingClientRect(); return { left: box.left, right: box.right, center: box.top + box.height / 2 }; });
            const send = footer.querySelector(".composer-submit-controls > :last-child").getBoundingClientRect();
            const label = footer.querySelector(".model-settings-control .model-settings-trigger-label");
            return { width: rect.width, left: rect.left, right: rect.right, bounds, sendWidth: send.width, labelWidth: label.clientWidth, labelScroll: label.scrollWidth };
          });
          assert.ok(geometry.bounds.every(box => box.left >= geometry.left - 1 && box.right <= geometry.right + 1), `${locale}/${id}/${width}: controls overflow ${JSON.stringify(geometry)}`);
          assert.ok(geometry.sendWidth >= 31, `${locale}/${id}/${width}: action shrank`);
          if (geometry.width > (id === "launcher" ? 560 : 420)) {
            const centers = geometry.bounds.map(box => box.center);
            assert.ok(Math.max(...centers) - Math.min(...centers) < 2, `${locale}/${id}/${width}: toolbar wrapped`);
          } else if (id === "launcher") {
            assert.ok(geometry.bounds.at(-1).center > geometry.bounds[0].center + 15,
              `${locale}/${width}: narrow launcher keeps labels visible by moving model and send controls onto their own row`);
          }
          if (width === 480) assert.ok(geometry.labelWidth < geometry.labelScroll, "long model name should truncate");
        }
        if (process.env.PIORA_COMPOSER_SCREENSHOTS) {
          const output = path.join(repo, "test-results", "composer-layout");
          await mkdir(output, { recursive: true });
          await page.screenshot({ path: path.join(output, `${locale}-${width}.png`), fullPage: true });
        }
      }
      await page.locator("#launcher, #conversation").evaluateAll(sections => sections.forEach(section => { section.style.width = "590px"; }));
      const conversation = page.locator("#conversation");
      const field = conversation.locator(".chat-composer-textarea");
      await page.evaluate(() => document.documentElement.dataset.theme = "dream");
      await field.focus();
      const fieldStyle = await field.evaluate(element => {
        const css = getComputedStyle(element);
        return [css.borderTopWidth, css.boxShadow, css.outlineStyle, element.closest(".chat-composer-surface").matches(":focus-within")];
      });
      assert.deepEqual(fieldStyle, ["0px", "none", "none", true], "the composer owns the focus ring even with the Dream skin");
      await page.evaluate(() => delete document.documentElement.dataset.theme);
      assert.equal(await conversation.locator(".model-settings-control button").first().getAttribute("title"), "DeepSeek V4.1 Flash Very Long Model Name");
      assert.equal(await conversation.locator(".model-settings-trigger .model-default-badge").count(), 0, "the default model has no extra composer badge");
      assert.equal(await page.locator("[data-permission-trigger]").count(), 0, "disabled approvals hide the control in both composers");
      const modelTrigger = conversation.locator(".model-settings-trigger:not([data-permission-trigger])");
      await modelTrigger.click();
      await page.locator(".model-settings-popover").waitFor();
      await page.locator(".model-settings-provider").first().waitFor();
      await verifyModelProviderChoices(page, modelTrigger, locale);
      await page.setViewportSize({ width: 390, height: 800 });
      const desktopConversationWidth = await conversation.evaluate(section => section.style.width);
      await conversation.evaluate(section => { section.style.width = "342px"; });
      const mobileModels = page.locator(".model-settings-popover");
      await modelTrigger.click();
      const betaProvider = mobileModels.getByRole("menuitem", { name: "beta-channel", exact: true });
      assert.equal(await betaProvider.getAttribute("aria-current"), "true");
      assert.equal(await betaProvider.getAttribute("aria-expanded"), "false");
      await betaProvider.click();
      assert.equal(await mobileModels.getByRole("menuitemradio", { name: "Beacon 7", checked: true }).isVisible(), true);
      const modelBounds = await mobileModels.boundingBox();
      assert.ok(modelBounds.x >= 7 && modelBounds.x + modelBounds.width <= 383, "mobile model groups fit inside the viewport");
      await betaProvider.click();
      await page.keyboard.press("Escape");
      await mobileModels.waitFor({ state: "hidden" });
      await conversation.evaluate((section, width) => { section.style.width = width; }, desktopConversationWidth);
      await page.setViewportSize({ width: 1440, height: 1100 });
      await conversation.locator('button[aria-haspopup="listbox"]').click();
      await page.getByRole("listbox").waitFor();
      await page.keyboard.press("Escape");
      await conversation.locator("textarea").fill("Check layout");
      await conversation.locator(".composer-submit-controls > button:not([data-permission-trigger])").click();
      assert.equal(await page.evaluate(() => window.sent), true);
      // Commands use the same editor; optional controls stay out of the way.
      const editor = conversation.locator("textarea").first();
      await editor.fill("/work");
      await page.getByRole("option").filter({ hasText: "/workflow" }).waitFor();
      const listId = await editor.getAttribute("aria-controls");
      assert.ok(listId);
      await page.keyboard.press("Tab");
      assert.equal(await editor.inputValue(), "/workflow ");
      await page.keyboard.type("Check the workspace");
      assert.equal(await conversation.locator("details[open]").count(), 0);
      await conversation.locator("summary").click();
      await conversation.getByRole("button", { name: locale === "zh-CN" ? "完成后再提问" : "Ask after completion" }).click();
      const query = conversation.getByRole("textbox", { name: locale === "zh-CN" ? "后续提问" : "Follow-up question", exact: true });
      await query.fill("Verify the result");
      await conversation.locator(".composer-submit-controls > button:not([data-permission-trigger])").click();
      const submission = await page.evaluate(() => window.submission);
      assert.equal(submission.text, "/workflow Check the workspace");
      assert.equal(submission.args[4].afterPrompt, "Verify the result");
      await editor.fill("/workflow Keep this as literal text");
      await conversation.locator("summary").click();
      await conversation.getByRole("button", { name: locale === "zh-CN" ? "作为普通消息发送" : "Send as plain message" }).click();
      assert.equal(await editor.inputValue(), "/workflow Keep this as literal text");
      await conversation.locator(".composer-submit-controls > button:not([data-permission-trigger])").click();
      assert.equal((await page.evaluate(() => window.submission)).args[4].inputMode, "text");
      const result = page.locator("#command-results");
      assert.equal(await result.locator("pre").count(), 0);
      await result.getByRole("button", { name: locale === "zh-CN" ? "查看详情" : "View details" }).click();
      assert.equal(await result.locator("pre").innerText(), "/name 项目检查");
      await result.getByRole("button", { name: locale === "zh-CN" ? "收起详情" : "Hide details" }).click();
      // Queue strips tuck behind the input while keeping their controls exposed.
      const chatWindowSource = await readFile(path.join(repo, "components/ChatWindow.tsx"), "utf8");
      assert.match(chatWindowSource, /queueContent=\{composerQueueContent\}/);
      assert.match(chatWindowSource, /const composerQueueContent = useMemo\(\(\) => \(\s*<ChatCommandQueue\s+records=\{chatCommands\.records\}\s+actions=\{queueActions\}\s+pendingMessages=\{queuedMessages\}\s+onPendingAction=\{handlePendingInputAction\}\s+onOpenPendingInSideChat=\{canOpenSideChat \? openPendingInSideChat : undefined\}\s*\/>/);
      await page.evaluate(() => window.setRuntimeQueue({steering:['same <b>literal</b>','same <b>literal</b>'],followUp:[],pendingInputs:[{id:'first',text:'same <b>literal</b>',kind:'steer'},{id:'second',text:'same <b>literal</b>',kind:'steer'}]}));
      const runtimeRegion = conversation.getByRole('region', { name: locale === 'zh-CN' ? '接下来执行' : 'Up next' });
      const restorePending = runtimeRegion.getByRole('button', { name: locale === 'zh-CN' ? '恢复排队' : 'Move to queue', exact: true });
      await restorePending.first().waitFor();
      assert.equal(await restorePending.count(), 2);
      await page.evaluate(() => window.setQueued([{commandId:'old-first',status:'delivered',preview:'same <b>literal</b>'},{commandId:'old-second',status:'delivered',preview:'same <b>literal</b>'}]));
      assert.equal(await runtimeRegion.locator('[class*="queueItem"]').count(), 2, 'delivered placeholders must not double the runtime rows');
      assert.doesNotMatch(await runtimeRegion.innerText(), /正在保存提交|Saving submission/);
      assert.equal(await runtimeRegion.locator('b').count(), 0);
      assert.equal(await runtimeRegion.getByRole('button', {name: locale === 'zh-CN' ? '移回输入框' : 'Recall to input'}).count(), 0);
      const runtimeBox = await runtimeRegion.boundingBox();
      const surfaceBox = await conversation.locator('.chat-composer-surface').boundingBox();
      assert.ok(runtimeBox.y < surfaceBox.y && runtimeBox.y + runtimeBox.height > surfaceBox.y, 'guidance shares the attached composer strip');
      await page.evaluate(() => window.failPendingAction=true);
      await restorePending.first().click();
      await runtimeRegion.getByRole('alert').waitFor();
      assert.equal(await restorePending.count(), 2, 'failed action preserves both messages');
      await page.evaluate(() => window.failPendingAction=false);
      await restorePending.first().click();
      assert.deepEqual(await page.evaluate(() => window.pendingAction), {id:'first',action:'queue'});
      await page.waitForFunction(() => window.pendingAction.id==='first');
      await runtimeRegion.locator('button').last().click();
      assert.deepEqual(await page.evaluate(() => window.pendingAction), {id:'second',action:'delete'});
      await runtimeRegion.waitFor({state:'hidden'});
      const longPreview = "Long queued message ".repeat(20);
      await page.evaluate(longPreview => window.setQueued([
        { commandId: "queued-first", status: "queued", preview: "我想参考 chatgpt 的设计" },
        { commandId: "queued-second", status: "accepted", preview: longPreview },
      ]), longPreview);
      const pendingQueue = conversation.getByRole("region", { name: locale === "zh-CN" ? "接下来执行" : "Up next" });
      const cancelQueued = pendingQueue.getByRole("button", { name: locale === "zh-CN" ? "取消" : "Cancel", exact: true });
      await pendingQueue.waitFor();
      assert.equal(await cancelQueued.count(), 1, "accepted submissions are not confirmed queue rows");
      assert.equal(await pendingQueue.getByRole("button", { name: longPreview, exact: true }).count(), 0);
      await page.evaluate(() => window.setQueued(current => current.map(item => item.commandId === "queued-second" ? { ...item, status: "queued" } : item)));
      await cancelQueued.nth(1).waitFor();
      await conversation.evaluate(section => section.style.setProperty("--chat-column-width", "520px"));
      for (const width of [900, 590, 320]) {
        await conversation.evaluate((section, width) => { section.style.width = width + "px"; }, width);
        const boxes = await conversation.evaluate(section => {
          const queue = section.querySelector('section[aria-label]');
          const rect = element => { const { left, right, top, bottom } = element.getBoundingClientRect(); return { left, right, top, bottom }; };
          return { queue: rect(queue), surface: rect(section.querySelector(".chat-composer-surface")), context: rect(section.querySelector(".chat-composer-context")), buttons: [...queue.querySelectorAll('button')].map(rect), overflow: queue.scrollWidth - queue.clientWidth };
        });
        assert.ok(Math.abs(boxes.queue.left - boxes.surface.left - 12) < 1 && Math.abs(boxes.surface.right - boxes.queue.right - 12) < 1, `${locale}/${width}: queue must be inset evenly ${JSON.stringify(boxes)}`);
        assert.ok(boxes.queue.top >= boxes.context.bottom && Math.abs(boxes.queue.bottom - boxes.surface.top - 14) < 1, "queue bottom tucks behind the input");
        assert.ok(boxes.buttons.every(button => button.bottom <= boxes.surface.top && button.left >= boxes.queue.left && button.right <= boxes.queue.right), "input must not cover queue actions");
        assert.ok(boxes.overflow <= 1, "long queued text must truncate without pushing actions out");
        assert.equal(await cancelQueued.count(), 2);
        assert.ok(await pendingQueue.locator('[title]').filter({ hasText: longPreview }).evaluate(element => element.scrollWidth > element.clientWidth), "preview should stay on one line");
      }
      await page.evaluate(()=>window.setQueued(current=>current.map((item,index)=>index===0?{...item,queuePaused:true}:item)));
      const resumeQueue=pendingQueue.getByRole("button",{name:locale==="zh-CN"?"继续排队":"Resume queue",exact:true});
      await resumeQueue.waitFor();
      const resumeBox=await resumeQueue.boundingBox(), pausedBox=await pendingQueue.boundingBox();
      assert.ok(resumeBox.x>=pausedBox.x && resumeBox.x+resumeBox.width<=pausedBox.x+pausedBox.width,"paused recovery controls stay inside the narrow composer");
      await resumeQueue.click();
      await resumeQueue.waitFor({state:"hidden"});
      assert.equal(await page.evaluate(()=>window.resumed),"queued-first");
      await page.evaluate(() => { window.editing = null; window.steered = null; window.cancelled = null; });
      assert.equal(await pendingQueue.getByRole('button', { name: locale === 'zh-CN' ? '选项' : 'Options', exact: true }).count(), 0);
      await pendingQueue.getByRole('button', { name: longPreview, exact: true }).click();
      const queueEditor = pendingQueue.getByRole("textbox", { name: locale === "zh-CN" ? "编辑消息" : "Edit message" });
      await queueEditor.waitFor();
      assert.equal(await queueEditor.inputValue(), longPreview, "edit restores the entire query");
      await queueEditor.fill("Edited queued query");
      await page.evaluate(() => { window.failQueueEdit = true; });
      const saveQueue = pendingQueue.getByRole("button", { name: locale === "zh-CN" ? "保存并排队" : "Save and queue" });
      await saveQueue.click();
      await pendingQueue.getByRole("alert").waitFor();
      assert.equal(await queueEditor.inputValue(), "Edited queued query", "a failed edit keeps the typed query");
      await page.evaluate(() => { window.failQueueEdit = false; });
      await saveQueue.click();
      await queueEditor.waitFor({ state: "hidden" });
      assert.deepEqual(await page.evaluate(() => window.edited), { id: "queued-second", text: "Edited queued query" });
      // A failed cancellation keeps the row and shows the failure locally.
      await page.evaluate(() => { window.failQueueCancel = true; });
      await cancelQueued.first().click();
      await pendingQueue.getByRole("alert").waitFor();
      assert.equal(await pendingQueue.getByRole("alert").innerText(), "Queue cancellation failed");
      assert.equal(await cancelQueued.count(), 2);
      await page.evaluate(() => { window.failQueueCancel = false; });
      await cancelQueued.last().click();
      assert.equal(await page.evaluate(() => window.cancelled), "queued-second");
      assert.equal(await cancelQueued.count(), 1);
      await conversation.evaluate(section => { section.style.width = "590px"; section.style.removeProperty("--chat-column-width"); });
      // Reset the remaining fixture to capture a clean single-row preview.
      await page.evaluate(() => window.setQueued([{ commandId: "queue-preview", status: "queued", preview: "我想参考 chatgpt 的设计" }]));
      await pendingQueue.locator('[data-live-tooltip="queue-preview"]').waitFor();
      if (process.env.PIORA_COMPOSER_SCREENSHOTS) {
        for (const dark of [false, true]) {
          await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
          await conversation.locator(".composer-column").screenshot({ path: path.join(repo, "test-results/composer-layout", `${locale}-queue-${dark ? "dark" : "light"}.png`) });
        }
        await page.evaluate(() => document.documentElement.classList.remove("dark"));
      }
      await pendingQueue.getByRole("button", { name: locale === "zh-CN" ? "切换引导" : "Switch to steering", exact: true }).click();
      assert.equal(await page.evaluate(() => window.steered), "queue-preview");
      await pendingQueue.waitFor({ state: "hidden" });
      assert.equal(await conversation.locator("textarea").count(), 1);
      // Many waiting messages scroll within the strip instead of taking over the chat.
      await page.evaluate(() => window.setQueued(Array.from({ length: 12 }, (_, index) => ({ commandId: "many-" + index, status: "queued", preview: "Pending message " + index }))));
      const queueList = pendingQueue.locator('[class*="queueList"]');
      assert.ok(await queueList.evaluate(element => element.scrollHeight > element.clientHeight && element.clientHeight <= 180));
      await queueList.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await cancelQueued.last().click();
      assert.equal(await page.evaluate(() => window.cancelled), "many-11");
      await page.evaluate(() => window.setQueued([]));
      await pendingQueue.waitFor({ state: "hidden" });
      await page.evaluate(() => window.setBusy(true));
      await conversation.locator(".streaming-stop-button").click();
      assert.equal(await page.evaluate(() => window.stopped), true);
      await page.evaluate(() => window.setBusy(true));
      const primary = conversation.locator(".streaming-action-primary");
      const hoverSendMode = async () => {
        await conversation.locator('.streaming-mode-picker').scrollIntoViewIfNeeded();
        await editor.hover();
        const rect = await conversation.locator('.streaming-mode-picker').boundingBox();
        assert.ok(rect);
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await conversation.locator('.streaming-mode-menu').waitFor({state:'visible'});
      };
      let queuedCount = 0;
      await editor.fill("Keep this draft when stopping");
      await page.evaluate(() => window.setStopping(true));
      await conversation.getByRole("status").filter({ hasText: /正在停止当前任务|The task is stopping/ }).waitFor();
      assert.equal(await primary.count(), 0);
      await editor.press("Enter");
      assert.equal(await editor.inputValue(), "Keep this draft when stopping");
      assert.equal(await page.evaluate(() => window.queuedInputs?.length ?? 0), 0);
      await page.evaluate(() => window.setStopping(false));
      await primary.waitFor();
      const modeLabels = locale === "zh-CN"
        ? { interrupt_stop: "终止并发送", steer: "引导", next_turn: "排队" }
        : { interrupt_stop: "Stop & send", steer: "Steer", next_turn: "Queue" };
      assert.equal(await primary.getAttribute("aria-label"), modeLabels.interrupt_stop);
      assert.equal(await page.evaluate(() => localStorage.getItem("piora-running-send-mode:v1")), null);
      await page.evaluate(() => { window.rejectSteer = true; });
      await hoverSendMode();
      await conversation.locator('[data-mode="steer"]').click();
      await conversation.getByRole("alert").filter({ hasText: /当前没有可接收干预|There is no active task/ }).waitFor();
      assert.equal(await editor.inputValue(), "Keep this draft when stopping", "an explicit rejection after durable storage restores the draft");
      await page.evaluate(() => { window.rejectSteer = false; });
      await editor.press("Enter");
      await page.waitForFunction(count => window.queuedInputs?.length === count, ++queuedCount);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: "Keep this draft when stopping", delivery: "interrupt_stop" });
      for (const channel of ["side", "shell"]) {
        await page.evaluate(channel => window.setChannel(channel), channel);
        await editor.fill("No interrupt on " + channel);
        await hoverSendMode();
        assert.deepEqual(await conversation.locator(".streaming-mode-actions button").evaluateAll(items => items.map(item => item.dataset.mode).sort()), ["next_turn", "steer"]);
        await page.keyboard.press("Escape");
        await editor.press("Enter");
        await page.waitForFunction(count => window.queuedInputs?.length === count, ++queuedCount);
        assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: "No interrupt on " + channel, delivery: "steer" });
      }
      await page.evaluate(() => window.setChannel("main"));
      await editor.fill("Check default");
      await hoverSendMode();
      assert.equal(await conversation.locator('[data-mode="steer"]').count(), 1);
      assert.equal(await conversation.locator('[data-mode="next_turn"]').count(), 1);
      const hoverMenu = conversation.locator('.streaming-mode-menu');
      const checkSendActions = async () => {
        const actions = await hoverMenu.locator('button[data-mode]').evaluateAll(buttons => buttons.map(button => ({
          mode: button.dataset.mode,
          width: button.clientWidth,
          content: button.scrollWidth,
          height: button.offsetHeight,
          title: button.getAttribute("title"),
          help: document.getElementById(button.getAttribute("aria-describedby"))?.textContent,
        })));
        assert.equal(actions.length, 3);
        for (const action of actions) {
          const context = `${locale} ${JSON.stringify(action)}`;
          assert.ok(action.content <= action.width + 1, context);
          assert.equal(action.height, 32, context);
          assert.equal(action.title, null, context);
          assert.ok(action.help?.length > 0, context);
        }
      };
      await hoverMenu.waitFor({state:'visible'});
      await conversation.locator('[data-mode="next_turn"]').hover();
      await page.waitForTimeout(230);
      assert.equal(await hoverMenu.isVisible(), true, 'moving into the options keeps the hover panel open');
      assert.equal(await page.evaluate(() => window.queuedInputs?.length ?? 0), queuedCount, 'hover never sends a message');
      await editor.hover();
      await hoverMenu.waitFor({state:'hidden'});
      const wideFont = await page.addStyleTag({ content: ".streaming-send-button { font-family: monospace; }" });
      await conversation.locator('.streaming-mode-picker').focus();
      await page.keyboard.press('ArrowUp');
      await hoverMenu.waitFor({state:'visible'});
      await checkSendActions();
      assert.equal(await conversation.locator('[data-mode="next_turn"]').evaluate(element => element === document.activeElement), true);
      await page.keyboard.press('Escape');
      await hoverMenu.waitFor({state:'hidden'});
      await wideFont.evaluate(style => style.remove());

      await editor.click();
      assert.equal(await conversation.locator(".streaming-send-button > .streaming-action-primary").count(), 1);
      for (const behavior of Object.keys(modeLabels)) {
        await page.evaluate(behavior => {
          const key = "piora-running-send-mode:v1";
          localStorage.setItem(key, behavior);
          window.dispatchEvent(new StorageEvent("storage", { key, newValue: behavior }));
        }, behavior);
        for (const trigger of ["click", "Enter"]) {
          const text = "Default " + behavior + trigger;
          await editor.fill(text);
          const label = modeLabels[behavior];
          assert.equal(await primary.getAttribute("aria-label"), label);
          assert.equal((await primary.innerText()).trim(), label);
          assert.ok((await primary.getAttribute("title")).length > label.length);
          if (trigger === "click") await primary.click(); else await editor.press("Enter");
          await page.waitForFunction(count => window.queuedInputs?.length === count, ++queuedCount);
          assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text, delivery: behavior });
        }
        const override = { steer: "next_turn", next_turn: "steer", interrupt_stop: "steer" }[behavior];
        await editor.fill("Temporary override");
        await hoverSendMode();
        await conversation.locator('.streaming-mode-menu').waitFor({ state: 'visible' });
        await conversation.locator('.streaming-mode-menu').evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
        const menuBounds = await conversation.locator('.streaming-mode-menu').boundingBox();
        const triggerBounds = await conversation.locator('.streaming-mode-picker').boundingBox();
        assert.ok(menuBounds && triggerBounds && menuBounds.y < triggerBounds.y && Math.abs(menuBounds.y + menuBounds.height - triggerBounds.y - triggerBounds.height) < 1, 'connected panel grows upward from the main button');
        const mainBounds = await conversation.locator('.streaming-send-button').boundingBox();
        assert.ok(Math.abs(menuBounds.width - mainBounds.width) < 1, 'alternative matches the send button width');
        assert.ok(Math.abs(menuBounds.x - mainBounds.x) < 1, 'alternative aligns with the send button');
        assert.equal(await conversation.locator('.streaming-mode-actions > button').count(), 3);
        await checkSendActions();
        await conversation.locator('[data-mode="' + override + '"]').click();
        await conversation.locator('.streaming-mode-menu').waitFor({ state: 'hidden' });
        await page.waitForFunction(count => window.queuedInputs?.length === count, ++queuedCount);
        assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: "Temporary override", delivery: override });
        await editor.fill('Check restored default');
        await hoverSendMode();
        assert.equal(await conversation.locator('[data-mode="' + behavior + '"]').count(), 1);
        assert.equal(await conversation.locator('[data-mode="' + override + '"]').count(), 1);
        await page.keyboard.press('Escape');
        await conversation.locator('.streaming-mode-menu').waitFor({ state: 'hidden' });
        await page.waitForTimeout(230);
        assert.equal(await conversation.locator('.streaming-mode-menu').isVisible(), false, 'Escape stays dismissed while the pointer remains over the arrow');
        assert.equal(await page.evaluate(() => localStorage.getItem('piora-running-send-mode:v1')), behavior);
      }
      // Enabling "Keep background tasks on interrupt" sends `interrupt` while keeping Stop & send as the single interrupt option.
      await page.evaluate(() => {
        const modeKey = "piora-running-send-mode:v1";
        const bgKey = "piora-interrupt-preserve-background:v1";
        localStorage.setItem(modeKey, "interrupt");
        localStorage.setItem(bgKey, "1");
        window.dispatchEvent(new StorageEvent("storage", { key: modeKey, newValue: "interrupt" }));
        window.dispatchEvent(new StorageEvent("storage", { key: bgKey, newValue: "1" }));
      });
      await editor.fill("Preserve background interrupt");
      assert.equal(await primary.getAttribute("aria-label"), modeLabels.interrupt_stop);
      await editor.press("Enter");
      await page.waitForFunction(count => window.queuedInputs?.length === count, ++queuedCount);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: "Preserve background interrupt", delivery: "interrupt" });
      await page.evaluate(() => {
        const modeKey = "piora-running-send-mode:v1";
        const bgKey = "piora-interrupt-preserve-background:v1";
        localStorage.setItem(modeKey, "next_turn");
        localStorage.setItem(bgKey, "0");
        window.dispatchEvent(new StorageEvent("storage", { key: modeKey, newValue: "next_turn" }));
        window.dispatchEvent(new StorageEvent("storage", { key: bgKey, newValue: "0" }));
      });
      await editor.fill('No default guidance binding');
      await editor.press('Control+Enter');
      assert.equal(await page.evaluate(() => window.queuedInputs.length), queuedCount);
      assert.equal(await editor.inputValue(), 'No default guidance binding');
      const shortcutSettings = page.locator('#shortcut-settings');
      const recorder = action => shortcutSettings.locator('[data-settings-id="conversation.' + action + 'Shortcut"] button').first();
      assert.equal(await shortcutSettings.locator('[data-settings-id="conversation.steerShortcut"]').count(), 0);
      // A saved steering binding must no longer intercept a normal send or cause conflicts.
      await page.evaluate(() => {
        const key = 'piora-chat-shortcuts:v2';
        const newValue = JSON.stringify({ version: 2, bindings: { send: 'Enter', steer: 'Control+Enter', newline: 'Shift+Enter' } });
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
      });
      await editor.fill('Retired guidance shortcut');
      await editor.press('Control+Enter');
      assert.equal(await page.evaluate(() => window.queuedInputs.length), queuedCount);
      await editor.fill('Queue after guidance');
      await editor.press('Enter');
      await page.waitForFunction(count => window.queuedInputs.length === count, ++queuedCount);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: 'Queue after guidance', delivery: 'next_turn' });
      await editor.fill('Keep newline');
      await editor.press('Shift+Enter');
      assert.equal(await page.evaluate(() => window.queuedInputs.length), queuedCount);
      assert.ok((await editor.inputValue()).includes('\n'));
      if (locale === "zh-CN") {
        await recorder("newline").click();
        await recorder("newline").press("Control+Enter");
        for (const input of [editor, page.locator("#room textarea")]) await verifyNewlineScroll(page, input);
        assert.equal(await page.evaluate(() => window.queuedInputs.length), queuedCount);
        await recorder("newline").click();
        await recorder("newline").press("Shift+Enter");
      }
      // Sending and newline remain independently configurable and reject conflicts.
      await recorder('send').click();
      await recorder('send').press('Shift+Enter');
      await shortcutSettings.getByRole('alert').waitFor();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('piora-chat-shortcuts:v2')).bindings.send), 'Enter');
      await recorder('send').press('Escape');
      await recorder('send').click();
      await recorder('send').press('Control+Enter');
      await recorder('newline').click();
      await recorder('newline').press('Alt+Enter');
      await page.waitForFunction(() => document.querySelector('#room').dataset.sendShortcut !== 'Enter');
      await editor.fill('Custom queued message');
      await editor.press('Control+Enter');
      await page.waitForFunction(count => window.queuedInputs.length === count, ++queuedCount);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: 'Custom queued message', delivery: 'next_turn' });
      await editor.fill('Custom guidance');
      await hoverSendMode();
      await conversation.locator('[data-mode="steer"]').click();
      await page.waitForFunction(count => window.queuedInputs.length === count, ++queuedCount);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs.at(-1)), { text: 'Custom guidance', delivery: 'steer' });
      // Newlines replace the selection and leave the caret after the inserted break.
      const roomEditor = page.locator('#room textarea');
      await roomEditor.fill('@');
      const mentions = page.locator('#room [role=listbox]');
      await mentions.waitFor();
      const selectedMention = mentions.locator('[aria-selected=true]');
      const isInMenu = option => {
        const { top, bottom } = option.getBoundingClientRect();
        const menu = option.parentElement.getBoundingClientRect();
        return top >= menu.top && bottom <= menu.bottom;
      };
      for (let i = 0; i < 14; i++) await roomEditor.press('ArrowDown');
      assert.match(await selectedMention.innerText(), /Member 13/);
      assert.ok(await selectedMention.evaluate(isInMenu), "keyboard navigation scrolls the last member into view");
      await roomEditor.press('ArrowDown');
      assert.ok(await selectedMention.evaluate(isInMenu), "wrapping back reveals the first option");
      assert.ok(await roomEditor.evaluate(node => node === document.activeElement));
      await roomEditor.press('Escape');
      for (const input of [editor, roomEditor]) {
        await input.fill('before REPLACE after');
        await input.evaluate(element => element.setSelectionRange(7, 14));
        await input.press('Alt+Enter');
        assert.equal(await input.inputValue(), 'before \n after');
        await page.waitForFunction(selector => document.querySelector(selector).selectionStart === 8, input === editor ? '#conversation textarea' : '#room textarea');
        await input.press('Shift+Enter');
        await input.press('Enter');
        assert.equal(await input.inputValue(), 'before \n after', 'old bindings must not remain active after customization');
      }
      assert.equal(await page.evaluate(() => window.queuedInputs.length), queuedCount);
      await roomEditor.fill('Shared group shortcut');
      await roomEditor.press('Control+Enter');
      await page.waitForFunction(() => window.roomInputs?.at(-1)?.content === 'Shared group shortcut');
      await page.waitForFunction(() => document.querySelector('#room textarea').value === '');
      await page.evaluate(() => window.setBusy(false));
      await editor.fill('Custom idle send');
      await editor.press('Control+Enter');
      await page.waitForFunction(() => window.submission?.text === 'Custom idle send');
      // Completing an exact slash command must not bypass a customized send key.
      await editor.fill('/workflow');
      await editor.press('Enter');
      assert.equal((await page.evaluate(() => window.submission)).text, 'Custom idle send');
      await editor.press('Control+Enter');
      await page.waitForFunction(() => window.submission?.text.trim() === '/workflow');
      // Custom shortcuts stay inert during IME composition, including a non-Enter binding.
      await recorder('send').click();
      await recorder('send').press('Control+Shift+S');
      await editor.fill('Composing message');
      await editor.dispatchEvent('compositionstart');
      await editor.press('Control+Shift+S');
      assert.equal((await page.evaluate(() => window.submission)).text.trim(), '/workflow');
      await editor.dispatchEvent('compositionend');
      await page.waitForTimeout(100);
      await editor.press('Control+Shift+S');
      await page.waitForFunction(() => window.submission?.text === 'Composing message');
      // A second tab loads all preferences and propagates edits back to both composers.
      const otherPage = await context.newPage();
      await otherPage.goto('http://localhost:43191/');
      const otherRecorder = otherPage.locator('#shortcut-settings [data-settings-id="conversation.sendShortcut"] button').first();
      await otherPage.waitForFunction(() => document.querySelector('#room').dataset.sendShortcut === JSON.parse(localStorage.getItem('piora-chat-shortcuts:v2')).bindings.send);
      assert.equal(await otherRecorder.locator('[role="img"]').getAttribute("aria-label"), "Ctrl+Shift+S");
      assert.deepEqual(await otherRecorder.locator("kbd").allTextContents(), ["⌃", "⇧", "S"]);
      await otherRecorder.click();
      await otherRecorder.press('Enter');
      await page.waitForFunction(() => document.querySelector('#room').dataset.sendShortcut === 'Enter');
      await otherPage.close();
      // Resetting newline does not change the send shortcut.
      await shortcutSettings.locator('[data-settings-id="conversation.newlineShortcut"] button').last().click();
      await editor.fill('Restored newline');
      await editor.press('Shift+Enter');
      assert.equal(await editor.inputValue(), 'Restored newline\n');
      assert.equal(await shortcutSettings.locator('[aria-labelledby="shortcut-group-input"] [data-settings-id^="conversation."]').count(), 2);
      await recorder('send').click();
      await recorder('send').press('Control+Enter');
      const resetAll = shortcutSettings.getByRole('button', { name: /Reset all|全部恢复默认/ });
      assert.equal(await resetAll.isEnabled(), true);
      await resetAll.click();
      assert.deepEqual(await recorder('newline').locator('kbd').allTextContents(), ['⇧', '↵']);
      assert.equal(await recorder('send').locator('[role="img"]').getAttribute('aria-label'), 'Enter');
      assert.equal(await resetAll.isEnabled(), false);
      if (process.env.PIORA_COMPOSER_SCREENSHOTS) {
        await shortcutSettings.evaluate(element => { element.style.height = 'auto'; });
        await shortcutSettings.screenshot({ path: path.join(repo, 'test-results/composer-layout', `${locale}-chat-shortcuts.png`) });
        await shortcutSettings.locator('section').filter({ has: page.locator('[data-settings-id="conversation.sendShortcut"]') }).screenshot({ path: path.join(repo, 'test-results/composer-layout', `${locale}-input-shortcuts.png`) });
        await shortcutSettings.evaluate(element => { element.style.height = ''; });
      }
      // Recovered ordinary drafts cannot carry a stale steering or interrupt delivery into idle sends.
      await page.evaluate(() => window.setBusy(false));
      for (const delivery of ["steer", "interrupt", "interrupt_stop"]) {
        await editor.fill('');
        const value = 'Recovered idle message ' + delivery;
        await page.evaluate(({ value, delivery }) => window.composer.restoreCommandDraft({value,files:[],images:[],commandInput:{delivery}}), { value, delivery });
        await page.waitForFunction(value => document.querySelector('#conversation textarea').value === value, value);
        await editor.press('Enter');
        await page.waitForFunction(value => window.submission?.text === value, value);
        assert.equal((await page.evaluate(() => window.submission)).args[4].delivery, 'next_turn');
      }
      for (const width of [480, 420, 320]) {
        await conversation.evaluate((section, width) => { section.style.width = width + "px"; }, width);
        await page.evaluate(() => window.setBusy(true));
        await conversation.locator("textarea").fill("Follow up");
        await conversation.locator(".streaming-action-primary").waitFor();
        const overflow = await conversation.locator(".chat-composer-footer").evaluate(footer => footer.scrollWidth - footer.clientWidth);
        assert.ok(overflow <= 1, `${locale}/${width}: streaming actions overflow by ${overflow}px`);
        await page.evaluate(() => window.setBusy(false));
        await conversation.locator("textarea").fill("/reload");
        await page.keyboard.press("Escape");
        const commandOverflow = await conversation.locator(".chat-composer-footer").evaluate(footer => footer.scrollWidth - footer.clientWidth);
        assert.ok(commandOverflow <= 1, `${locale}/${width}: command action overflows by ${commandOverflow}px`);
      }
      if (process.env.PIORA_COMPOSER_SCREENSHOTS) {
        const output = path.join(repo, "test-results", "composer-layout");
        await page.addStyleTag({ content: "#launcher{display:none}#root>main{padding:28px;max-width:780px;margin:auto}#conversation,#command-results{width:100%!important}#conversation{padding-top:12px}body{min-height:500px}" });
        await conversation.evaluate(section => { section.style.width = "100%"; });
        // Switching away from the literal submission starts a new command draft.
        await editor.fill("Hello");
        await editor.fill("/workflow Check the workspace and verify the changes");
        await page.keyboard.press("Escape");
        await page.locator("#root>main").screenshot({ path: path.join(output, `${locale}-commands.png`) });
        await conversation.locator("summary").click();
        await page.locator("#root>main").screenshot({ path: path.join(output, `${locale}-command-options.png`) });
        await conversation.locator("summary").click();
        await page.evaluate(() => document.documentElement.classList.add("dark"));
        await page.locator("#root>main").screenshot({ path: path.join(output, `${locale}-commands-dark.png`) });
      }
      await page.locator("#launcher").evaluate(el => { el.style.display = "block"; });
      await page.locator("#launcher textarea").fill("Start without permission setup");
      await page.locator("#launcher .composer-submit-controls > button").click();
      await page.waitForFunction(() => window.launchRequest);
      assert.equal((await page.evaluate(() => window.launchRequest)).prompt.permissionMode, "full");
      assert.ok(retiredRequests.includes("GET"), "saved permission preferences remain readable while controls are hidden");

      // Reload restores the saved running-send choice, including keyboard sends.
      assert.equal(await page.evaluate(() => localStorage.getItem('piora-running-send-mode:v1')), 'next_turn');
      await page.reload();
      await conversation.locator('textarea').waitFor();
      await page.evaluate(() => window.setBusy(true));
      await editor.fill('Persisted queue preference');
      assert.equal(await primary.getAttribute('aria-label'), locale === 'zh-CN' ? '排队' : 'Queue');
      await editor.press('Enter');
      await page.waitForFunction(() => window.queuedInputs?.length === 1);
      assert.deepEqual(await page.evaluate(() => window.queuedInputs[0]), { text: 'Persisted queue preference', delivery: 'next_turn' });

      // Exercise the approved launcher layout with the real production components.
      // Only API data is synthetic; all mode, project, template and send actions use UI.
      const launcher = page.locator("#launcher");
      const topbar = launcher.locator(".chat-composer-topbar");
      const projectBar = topbar.locator("[data-new-session-project-bar]");
      const projectTrigger = projectBar.locator('[class*="projectTrigger"]');
      await page.evaluate(() => { window.setBusy(false); window.setShowChip(true); });
      const chip = conversation.getByTitle("C:/empty-project");
      await chip.waitFor();
      for (const width of [900, 320]) {
        await conversation.evaluate((section, width) => { section.style.width = width + "px"; }, width);
        const badge = await chip.boundingBox();
        const surface = await conversation.locator(".chat-composer-surface").boundingBox();
        assert.ok(surface.y >= badge.y + badge.height + 4, "the new project's directory chip clears the input border");
      }
      await conversation.evaluate(section => { section.style.removeProperty("width"); window.setShowChip(false); });
      await chip.waitFor({ state: "detached" });
      const assertProjectBarLayout = async () => {
        const { bar, controls, surface, heading, panel } = await launcher.evaluate(panel => {
          const strip = panel.querySelector("[data-new-session-project-bar]");
          const box = element => element.getBoundingClientRect().toJSON();
          return {
            bar: box(strip), controls: [...strip.children].map(box),
            surface: box(panel.querySelector(".chat-composer-surface")),
            heading: box(panel.querySelector("h1")), panel: box(panel),
          };
        });
        const inset = bar.left - surface.left;
        assert.ok(inset >= 4 && inset <= 16 && Math.abs(inset - (surface.right - bar.right)) < 1,
          locale + ": the project bar spans the composer with equal insets");
        const overlap = bar.bottom - surface.top;
        assert.ok(overlap >= 4 && overlap <= 8, "the project bar tucks under the top edge of the input");
        assert.ok(Math.abs(surface.top - controls[0].bottom - 10) < 1, "keep a 10px gap below the project selector");
        const visibleBarCenter = (bar.top + surface.top) / 2;
        assert.ok(controls[0].left - bar.left < 16 && controls.every((box, index) =>
          box.left >= bar.left && box.right <= bar.right && box.bottom <= surface.top
          && Math.abs(box.top + box.height / 2 - visibleBarCenter) < 1
          && (index === 0 || box.left >= controls[index - 1].right - 1)), "project controls stay left aligned in a single row without overlap");
        const center = box => box.x + box.width / 2;
        assert.ok(Math.abs(center(heading) - center(surface)) < 1 && Math.abs(center(surface) - center(panel)) < 1,
          locale + ": the heading and composer share the center of the chat pane");
      };
      await projectTrigger.waitFor();
      assert.equal(await projectBar.locator(":scope > *").count(), 1, "the project bar starts with the folder picker alone");
      assert.equal(await projectTrigger.locator("svg").count(), 1, "the project picker shows only its folder icon");
      for (const width of [900, 320]) {
        await launcher.evaluate((section, width) => {
          section.style.width = width + "px";
          section.style.setProperty("--chat-column-width", "100%");
        }, width);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await launcher.getByTestId("workflow-mode-toggle").count(), 0, "disabled laboratory features hide the mode controls");
        assert.equal(await topbar.locator("button").count(), 1, "the project picker is the only control above the launcher input");
        assert.equal(await topbar.locator('[class*="SystemPromptSelector"]').count(), 0, "the system prompt stays out of the project bar");
        await assertProjectBarLayout();
        const disabledFooterPromptOrder = await launcher.locator(".chat-composer-footer").evaluate(footer => {
          const prompt = footer.querySelector('[class*="SystemPromptSelector"][aria-haspopup="listbox"]');
          const optimize = footer.querySelector(".prompt-optimize-button");
          return Boolean(prompt && optimize && prompt.compareDocumentPosition(optimize) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        assert.equal(disabledFooterPromptOrder, true, "the footer keeps the system prompt before optimization when laboratory modes are disabled");
      }
      laboratoryEnabled = true;
      approvalEnabled = true;
      await page.reload();
      const templateTrigger = launcher.locator('.chat-composer-footer [class*="SystemPromptSelector"][aria-haspopup="listbox"]');
      const addTrigger = launcher.getByTestId("composer-add-trigger");
      await addTrigger.waitFor();
      await templateTrigger.waitFor();
      await launcher.locator('[data-permission-trigger]').waitFor();
      await page.addStyleTag({ content: "#command-results,#conversation,#room,#shortcut-settings{display:none}#launcher{margin-inline:auto;height:680px}#root>main{padding:24px}" });
      assert.equal(await launcher.locator('[class*="eyebrow"]').count(), 0, "the redundant new-task eyebrow is removed");
      assert.equal(await topbar.locator("button").count(), 1, "only the project picker is above the input");
      assert.equal(await launcher.getByTestId("workflow-plan-pill").count(), 0, "Agent mode has no persistent Plan pill");
      assert.equal(await launcher.getByTestId("workflow-goal-pill").count(), 0, "Agent mode has no persistent Goal pill");
      await addTrigger.click();
      assert.equal(await addTrigger.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await addTrigger.getAttribute("aria-expanded"), "false", "Escape closes the add menu while its trigger has focus");
      assert.equal(await addTrigger.evaluate(element => document.activeElement === element), true);
      await addTrigger.click();
      await launcher.getByTestId("composer-add-plan-mode").focus();
      await page.keyboard.press("Escape");
      assert.equal(await addTrigger.getAttribute("aria-expanded"), "false", "Escape closes the add menu from an option");
      assert.equal(await addTrigger.evaluate(element => document.activeElement === element), true, "Escape returns focus to the add trigger");
      const settleLayout = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const capture = process.env.PIORA_COMPOSER_SCREENSHOTS ? path.join(repo, ".verification", "launcher-composer-ux") : null;
      if (capture) await mkdir(capture, { recursive: true });
      const assertFooterWorkflowOrder = async (composer, hasFooterPrompt = false) => {
        const order = await composer.locator(".chat-composer-footer").evaluate(footer => {
          const permission = footer.querySelector("[data-permission-trigger]");
          const prompt = footer.querySelector('[class*="SystemPromptSelector"][aria-haspopup="listbox"]');
          const optimize = footer.querySelector(".prompt-optimize-button");
          return { permissionBeforePrompt: Boolean(permission && prompt && permission.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING),
            promptBeforeOptimize: Boolean(prompt && optimize && prompt.compareDocumentPosition(optimize) & Node.DOCUMENT_POSITION_FOLLOWING) };
        });
        if (hasFooterPrompt) assert.deepEqual(order, { permissionBeforePrompt: true, promptBeforeOptimize: true }, "permission, system prompt and optimization retain their order");
      };
      for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
        for (const [width, fontSize] of [[900, 14], [590, 14], [420, 14], [320, 14], [420, 20], [320, 20]]) {
          await launcher.evaluate((section, width) => { section.style.width = width + "px"; section.style.setProperty("--chat-column-width", "100%"); }, width);
          await page.evaluate(fontSize => { document.documentElement.style.fontSize = fontSize + "px"; }, fontSize);
          await settleLayout();
          await assertProjectBarLayout();
          await addTrigger.click();
          assert.equal(await launcher.getByTestId("composer-add-plan-mode").getAttribute("aria-checked"), "false");
          await launcher.getByTestId("composer-add-plan-mode").click();
          const pill = launcher.getByTestId("workflow-plan-pill");
          await pill.waitFor();
          assert.equal(await launcher.locator(".chat-composer-footer").getAttribute("data-workflow-mode"), "plan");
          const geometry = await launcher.locator(".chat-composer-footer").evaluate(footer => {
            const rect = element => { const { left, right, top, bottom } = element.getBoundingClientRect(); return { left, right, top, bottom }; };
            return { frame: rect(footer), overflow: footer.scrollWidth - footer.clientWidth,
              controls: [...footer.querySelectorAll("button,input")].filter(node => getComputedStyle(node).visibility !== "hidden" && node.getBoundingClientRect().width > 0).map(rect) };
          });
          assert.ok(geometry.overflow <= 1, locale + "/" + width + ": footer must not overflow");
          assert.ok(geometry.controls.every(box => box.left >= geometry.frame.left - 1 && box.right <= geometry.frame.right + 1), "footer controls stay within the composer");
          assert.ok(geometry.controls.every((box, index) => geometry.controls.slice(index + 1).every(other => box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1)), "footer controls do not overlap");
          await assertFooterWorkflowOrder(launcher, true);
          await pill.click();
          assert.equal(await launcher.getByTestId("workflow-plan-pill").count(), 0, "the Plan pill exits Plan mode");
        }
      }
      await page.evaluate(() => { document.documentElement.classList.remove("dark"); document.documentElement.style.removeProperty("font-size"); });
      await launcher.evaluate(section => { section.style.width = "900px"; });
      await settleLayout();
      await projectTrigger.click();
      const projectPopup = page.locator('[data-session-context="projects"]');
      await projectPopup.waitFor();
      const projectBounds = await projectPopup.boundingBox();
      const projectButtonBounds = await projectTrigger.boundingBox();
      const viewport = page.viewportSize();
      const hasSpaceAbove = projectButtonBounds.y - 16 >= 320;
      const gap = hasSpaceAbove
        ? projectButtonBounds.y - projectBounds.y - projectBounds.height
        : projectBounds.y - projectButtonBounds.y - projectButtonBounds.height;
      assert.ok(Math.abs(gap - 8) <= 1, `desktop menu stays anchored on the side with room: ${JSON.stringify({ projectBounds, projectButtonBounds, viewport })}`);
      assert.ok(projectBounds.x >= 8 && projectBounds.x + projectBounds.width <= viewport.width - 8
        && projectBounds.y >= 8 && projectBounds.y + projectBounds.height <= viewport.height - 8,
      "desktop project selection stays inside the viewport");
      if (capture) await page.screenshot({ path: path.join(capture, `${locale}-project-menu.png`) });
      const projectSearch = projectPopup.locator("input");
      await page.waitForFunction(element => document.activeElement === element, await projectSearch.elementHandle());
      assert.equal(await projectSearch.evaluate(element => document.activeElement === element), true, "project selection focuses its existing search");
      await projectSearch.fill("a-very-long-project-name");
      await projectSearch.press("ArrowDown");
      assert.ok(await projectSearch.getAttribute("aria-activedescendant"), "arrow keys highlight a matching project");
      await projectSearch.press("Enter");
      await page.waitForFunction(() => document.activeElement === document.querySelector("#launcher textarea"));
      assert.equal(await launcher.locator("textarea").evaluate(element => document.activeElement === element), true, "choosing a project still returns focus to the input");
      assert.equal(await projectPopup.count(), 0);
      assert.equal(await topbar.locator("button").count(), 2, "a selected project shows the project picker and more settings");
      await assertProjectBarLayout();
      await assertFooterWorkflowOrder(launcher, true);
      if (capture) {
        for (const dark of [false, true]) {
          await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
          await launcher.screenshot({ path: path.join(capture, `${locale}-${dark ? "dark" : "light"}-900-selected-collapsed.png`) });
        }
        await page.evaluate(() => document.documentElement.classList.remove("dark"));
      }
      await launcher.evaluate(section => { section.style.width = "320px"; });
      await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
      await settleLayout();
      await assertProjectBarLayout();
      assert.ok(await projectTrigger.locator("span").evaluate(label => label.scrollWidth > label.clientWidth),
        "the long project label truncates in a narrow composer at large text size");
      assert.equal(await projectTrigger.getAttribute("title"), "/workspace/a-very-long-project-name-for-layout-checks");
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await launcher.evaluate(section => { section.style.width = "900px"; });
      await projectTrigger.click();
      await projectPopup.getByRole("button", { name: locale === "zh-CN" ? "不关联项目" : "Work without a project" }).click();
      assert.equal(await topbar.locator("button").count(), 1, "projectless mode removes the Git controls");
      await projectTrigger.click();
      await projectPopup.getByRole("option").filter({ hasText: "a-very-long-project-name" }).click();
      const more = topbar.getByRole("button", { name: locale === "zh-CN" ? "更多项目设置" : "More project settings" });
      await more.click();
      const gitPanel = page.locator('[data-session-context="git"]');
      const branchRow = gitPanel.getByRole("button", { name: /^(分支|Branch)/ });
      const assertLongBranchLayout = async row => {
        const layout = await row.evaluate(button => {
          const label = button.querySelector("span");
          const branch = button.querySelector("small");
          const text = document.createRange();
          text.selectNodeContents(label);
          const arrow = button.lastElementChild.getBoundingClientRect();
          return {
            labelLines: text.getClientRects().length,
            branchWidth: branch.clientWidth,
            branchTextWidth: branch.scrollWidth,
            branchTitle: branch.title,
            arrowInside: arrow.right <= button.getBoundingClientRect().right,
          };
        });
        assert.equal(layout.labelLines, 1, "the branch label stays on one line");
        assert.ok(layout.branchTextWidth > layout.branchWidth && layout.branchWidth > 0, "only the branch value truncates");
        assert.equal(layout.branchTitle, longBranch);
        assert.ok(layout.arrowInside, "the submenu arrow stays inside the row");
      };
      await assertLongBranchLayout(branchRow);
      if (capture) await page.screenshot({ path: path.join(capture, `${locale}-git-long-branch.png`) });
      await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
      const worktreeSwitch = gitPanel.getByRole("switch");
      await worktreeSwitch.click();
      await assertLongBranchLayout(gitPanel.getByRole("button", { name: /^(起始分支|Base branch)/ }));
      await worktreeSwitch.click();
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await branchRow.click();
      const branchesPanel = page.locator('[data-session-context="branches"]');
      const branchSearch = branchesPanel.getByRole("combobox");
      await branchSearch.waitFor();
      if (capture) await page.screenshot({ path: path.join(capture, `${locale}-branch-menu.png`) });
      await branchSearch.fill("feature/");
      assert.equal(await branchesPanel.getByRole("option").count(), 1);
      await branchSearch.press("Enter");
      await gitPanel.getByText("feature/project-menu", { exact: true }).waitFor();
      assert.equal(branchUpdates.at(-1).create, false);
      assert.equal(branchUpdates.at(-1).cwd, "/workspace/a-very-long-project-name-for-layout-checks");
      await branchRow.click();
      await branchesPanel.getByRole("button", { name: locale === "zh-CN" ? "创建并检出分支…" : "Create and check out branch…" }).click();
      const newBranch = page.locator('[data-session-context="create"]');
      await newBranch.getByRole("textbox").fill("topic/new-chat");
      await newBranch.getByRole("button", { name: locale === "zh-CN" ? "创建并检出" : "Create and check out" }).click();
      await gitPanel.getByText("topic/new-chat", { exact: true }).waitFor();
      assert.equal(branchUpdates.at(-1).create, true);
      await page.keyboard.press("Escape");
      await gitPanel.waitFor({ state: "hidden" });
      assert.equal(await more.evaluate(element => document.activeElement === element), true);

      const composerBeforePopup = await launcher.locator(".chat-composer-surface").boundingBox();
      await templateTrigger.click();
      const templatePopup = page.locator('[class*="SystemPromptSelector"][class*="_popup"]').filter({ has: page.getByRole("listbox") });
      await templatePopup.waitFor();
      await templatePopup.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
      assert.equal(await templatePopup.evaluate(element => element.parentElement === document.body), true, "system prompt selection keeps its body portal");
      const templateBounds = await templatePopup.boundingBox();
      const templateButtonBounds = await templateTrigger.boundingBox();
      assert.equal(await templateTrigger.evaluate(button => Boolean(button.closest(".chat-composer-footer"))), true, "the system prompt popup remains anchored to its relocated footer trigger");
      assert.ok(templateBounds.y >= templateButtonBounds.y + templateButtonBounds.height + 5,
        `system prompt selection keeps its default downward placement when space permits: ${JSON.stringify({ templateBounds, templateButtonBounds, viewport: page.viewportSize() })}`);
      assert.ok(templateBounds.x >= 8 && templateBounds.x + templateBounds.width <= page.viewportSize().width - 8, "system prompt popup respects viewport edges");
      assert.deepEqual(await launcher.locator(".chat-composer-surface").boundingBox(), composerBeforePopup, "popups overlay rather than push the composer");
      await templatePopup.getByRole("option").last().click();
      assert.equal(await templateTrigger.evaluate(element => document.activeElement === element), true, "choosing a prompt returns focus to its trigger");
      await templateTrigger.press("Enter");
      await templatePopup.waitFor();
      await page.keyboard.press("Escape");
      await templatePopup.waitFor({ state: "hidden" });
      assert.equal(await templateTrigger.evaluate(element => document.activeElement === element), true, "keyboard dismissal returns focus to the footer prompt trigger");
      await page.setViewportSize({ width: 390, height: 800 });
      await launcher.evaluate(section => { section.style.width = "342px"; });
      await projectTrigger.click();
      await projectPopup.waitFor();
      const mobileProject = await projectPopup.boundingBox();
      assert.equal(await projectPopup.evaluate(element => getComputedStyle(element).position), "fixed", "mobile project selection retains its bottom sheet");
      assert.ok(mobileProject.x >= 9 && mobileProject.x + mobileProject.width <= 381 && mobileProject.y + mobileProject.height <= 791,
        "mobile project sheet stays inside the screen");
      assert.equal(await page.locator("[data-session-context-backdrop]").isVisible(), true, "mobile project selection keeps its dismissing backdrop");
      await page.keyboard.press("Escape");
      await projectPopup.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 1440, height: 1100 });
      await launcher.evaluate(section => { section.style.width = "900px"; });
      await addTrigger.click();
      await launcher.getByTestId("composer-add-goal-mode").click();
      const goalPill = launcher.getByTestId("workflow-goal-pill");
      await goalPill.waitFor();
      assert.equal(await launcher.locator("textarea").getAttribute("data-goal-drafting"), "true");
      assert.equal(await launcher.locator("textarea").getAttribute("rows"), "3", "Goal drafting enlarges the input");
      await launcher.locator("textarea").fill("Implement the approved launcher UX");
      await launcher.locator(".composer-submit-controls > button").click();
      await page.waitForFunction(() => window.launchRequest?.prompt.message === "Implement the approved launcher UX");
      const approvedLaunch = await page.evaluate(() => window.launchRequest);
      assert.deepEqual(approvedLaunch.prompt.commandInput.workflow, { mode: "goal", turnBudget: 10 });
      assert.equal(approvedLaunch.prompt.permissionMode, "full");
      assert.equal(approvedLaunch.cwd, "/workspace/a-very-long-project-name-for-layout-checks");

      await more.click();
      await gitPanel.getByRole("switch").click();
      await gitPanel.getByRole("button", { name: /^(起始分支|Base branch)/ }).click();
      await branchesPanel.getByRole("option", { name: "main", exact: true }).click();
      assert.equal(branchUpdates.length, 2, "choosing a worktree base leaves the local branch alone");
      await page.keyboard.press("Escape");
      await gitPanel.waitFor({ state: "hidden" });
      const launcherEditor = launcher.locator("textarea");
      await launcherEditor.fill("Start in the new worktree");
      await launcher.locator(".composer-submit-controls > button").click();
      await launcher.getByRole("alert").filter({ hasText: "Fixture checkout failed" }).waitFor();
      await page.waitForFunction(() => document.querySelector("#launcher textarea").value === "Start in the new worktree");
      await launcher.locator(".composer-submit-controls > button").click();
      await page.waitForFunction(() => window.launchRequest?.cwd === "/workspace/new-worktree");
      assert.equal(worktreeRequests.length, 2);
      assert.equal(worktreeRequests[0].branch, worktreeRequests[1].branch, "retry reuses the same worktree identity");
      assert.equal(worktreeRequests[1].startBranch, "main");
      assert.equal((await page.evaluate(() => window.launchRequest)).projectRoot, approvedLaunch.cwd);

      await page.addStyleTag({ content: "#launcher{display:none}#conversation{display:block!important;margin-inline:auto}" });
      await page.evaluate(() => { window.setBusy(false); window.setConversationWorkflowEnabled(true); });
      const conversationFooter = conversation.locator(".chat-composer-footer");
      const conversationAdd = conversation.getByTestId("composer-add-trigger");
      await conversationAdd.waitFor();
      await conversation.locator("[data-permission-trigger]").waitFor();
      await conversationAdd.click();
      await conversation.getByTestId("composer-add-plan-mode").click();
      const planPill = conversation.getByTestId("workflow-plan-pill");
      await planPill.waitFor();
      await editor.fill("Continue with a visible Plan");
      for (const state of ["streaming", "workflowBusy"]) {
        await page.evaluate(state => { window.setBusy(state === "streaming"); window.setWorkflowBusy(state === "workflowBusy"); }, state);
        assert.equal(await planPill.isDisabled(), true, state + " disables changes while retaining the mode");
        assert.equal(await editor.inputValue(), "Continue with a visible Plan", state + " preserves the draft");
        await conversationAdd.click();
        assert.equal(await conversation.getByTestId("composer-add-plan-mode").isDisabled(), true);
        assert.equal(await conversation.getByTestId("composer-add-goal-mode").isDisabled(), true);
        await page.evaluate(() => { window.stopped = false; });
        await page.keyboard.press("Escape");
        assert.equal(await conversationAdd.getAttribute("aria-expanded"), "false");
        assert.equal(await page.evaluate(() => window.stopped), false, "closing the menu must not stop a running task");
        for (const width of [900, 420, 320]) {
          await conversation.evaluate((section, width) => { section.style.width = width + "px"; }, width);
          await settleLayout();
          const layout = await conversationFooter.evaluate(footer => {
            const rect = node => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; };
            return { frame: rect(footer), overflow: footer.scrollWidth - footer.clientWidth,
              controls: [...footer.querySelectorAll("button,input")].filter(node => getComputedStyle(node).visibility !== "hidden" && node.getBoundingClientRect().width > 0).map(rect) };
          });
          assert.ok(layout.overflow <= 1, state + "/" + width + ": footer must not overflow");
          assert.ok(layout.controls.every(box => box.left >= layout.frame.left - 1 && box.right <= layout.frame.right + 1), "conversation controls remain inside the composer");
          assert.ok(layout.controls.every((box, index) => layout.controls.slice(index + 1).every(other => box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1)), "conversation controls do not overlap");
        }
        await page.evaluate(() => { window.setBusy(false); window.setWorkflowBusy(false); });
        assert.equal(await planPill.isDisabled(), false);
      }
      await page.evaluate(() => window.setBusy(true));
      await conversationFooter.locator(".streaming-action-primary").click();
      await page.waitForFunction(() => window.queuedInputs?.at(-1)?.text === "Continue with a visible Plan");
      assert.deepEqual(await page.evaluate(() => window.lastQueuedOptions.workflow), { mode: "plan", turnBudget: 10 }, "queued input retains the active workflow");
      assert.equal(await editor.inputValue(), "", "queueing clears the submitted draft");
      assert.equal(await conversationFooter.locator(".streaming-stop-button").isVisible(), true);
      await page.evaluate(() => window.setBusy(false));
      await planPill.click();
      assert.equal(await conversation.getByTestId("workflow-plan-pill").count(), 0);
      await conversationAdd.click();
      await conversation.getByTestId("composer-add-goal-mode").click();
      await conversation.getByTestId("workflow-goal-pill").waitFor();
      await editor.fill("Continue with a Goal");
      await conversation.locator(".composer-submit-controls > button").click();
      await page.waitForFunction(() => window.submission?.text === "Continue with a Goal");
      assert.deepEqual((await page.evaluate(() => window.submission)).args[4].workflow, { mode: "goal", turnBudget: 10 }, "the submitted objective retains Goal mode and its budget");
      assert.equal(await editor.inputValue(), "");
      assert.equal(await conversation.getByTestId("workflow-goal-pill").count(), 0, "a submitted Goal leaves drafting mode");
      assert.deepEqual(errors, []);
      await context.close();
    }
  } catch (error) {
    if (process.env.PIORA_COMPOSER_SCREENSHOTS) {
      const lastPage = browser?.contexts().at(-1)?.pages().at(-1);
      if (lastPage) {
        const output = path.join(repo, ".verification", "launcher-composer-ux");
        await mkdir(output, { recursive: true });
        await lastPage.screenshot({ path: path.join(output, `failure-${Date.now()}.png`), fullPage: true }).catch(() => {});
      }
    }
    throw error;
  } finally {
    await browser?.close();
    assert.ok(path.resolve(directory).startsWith(path.join(path.resolve(tmpdir()), "piora-composer-layout-")));
    await rm(directory, { recursive: true, force: true });
  }
});
