import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { bundleLayout } from "../scripts/testing/layout-bundle.mjs";

const root = path.resolve(import.meta.dirname,"..");
const captures = path.join(root,".verification/composer-adaptive");
const fixture = `import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatInput } from "@/components/ChatInput";
import { I18nProvider } from "@/hooks/useI18n";
import { BackgroundTasksPill, openBackgroundTasksDrawer } from "@/components/background-tasks/BackgroundTasksPill";
import { RunChangesSummary } from "@/components/workspace/RunChangesSummary";
import { SystemPromptSelector } from "@/components/SystemPromptSelector";
const sessionId="chat-layout";
const provider="ModelProvider"+"Long".repeat(15);
const models=Array.from({length:20},(_,i)=>({provider,id:"model-"+i,name:"Model "+i+" "+"LongModelName".repeat(10)}));
const options=["确认修改范围","先检查主线分支并运行测试","保留待确认的项目设置和工作区记录","查看运行结果并检查最近一次提交的变更"].map((label,i)=>({id:"o"+i,label,insertText:label,evidence:label,recommended:false}));
const noop=()=>{};
window.fetch=async(url)=>{
  const path=new URL(url,location.href).pathname;
  if(path.endsWith("/tool-approval"))return Response.json({enabled:true});
  if(path.endsWith("/laboratory"))return Response.json({planGoalEnabled:true});
  if(path.endsWith("/reply-suggestions"))return Response.json({groups:[{id:"g",selectionMode:"multiple",title:"操作",options}]});
  if(path.endsWith("/system-prompt"))return Response.json({selectorVisible:true,templates:[{id:"test",name:"A very long system prompt template for narrow displays",prompt:"Good"}],defaultTemplateId:"test"});
  if(path.endsWith("/background-tasks"))return Response.json({tasks:[1,2,3].map(i=>({id:"running-"+i,sessionId,status:"running",startedAt:Date.now()-1000,command:"npm run "+"long-running-command-".repeat(16)}))});
  return Response.json({});
};
function App(){
 const [permission,change]=useState("full");
 const [model,select]=useState({provider,modelId:"model-1"});
 return <main className="workspace-main" style={{display:"flex",flexDirection:"column",justifyContent:"flex-end",height:"100dvh"}}>
   <div style={{paddingInline:16}}><BackgroundTasksPill sessionId={sessionId}>
     <RunChangesSummary snapshot={{sessionId,runId:"run",files:[{path:"a.ts",kind:"modified",additions:42,deletions:8},{path:"b.ts",kind:"added"}],uncheckedCount:24}} expanded={false} onToggle={noop}/>
   </BackgroundTasksPill></div>
   <ChatInput onSend={noop} onAbort={noop} isStreaming={false} variant="conversation" onOpenBackgroundTasks={()=>openBackgroundTasksDrawer(sessionId)}
     replySource={{sessionId,sourceEntryId:"source",leafId:"leaf",text:"请选择下一步"}}
     model={model} modelList={models} onModelChange={async(provider,modelId)=>{select({provider,modelId});return true}}
     onThinkingLevelChange={noop} onCompact={noop} thinkingLevel="high"
     workflow={{mode:"agent",turnBudget:10}} toolPermission={{mode:permission,legacy:false}} onToolPermissionChange={change}
     toolbarControl={<SystemPromptSelector selection={{mode:"default"}} onChange={noop}/>} />
 </main>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`;

test("composer menus and notices remain reachable across narrow, short and rotated windows", { timeout: 160000 }, async t => {
  const build = await mkdtemp(path.join(tmpdir(), "piora-composer-adaptive-"));
  t.after(() => rm(build,{recursive:true,force:true}));
  await bundleLayout(build,fixture);
  await mkdir(captures,{recursive:true});
  const css = await readFile(path.join(root,"node_modules/tailwindcss/preflight.css"),"utf8")
    + (await readFile(path.join(root,"app/globals.css"),"utf8")).replace(/^@import.*$/gm,"");
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale:"zh-CN", reducedMotion:"reduce" });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); t.diagnostic(e.stack); });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => localStorage.setItem("pi-locale","zh-CN"));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "composer.test") return route.abort();
    if (url.pathname.endsWith(".js")) return route.fulfill({contentType:"text/javascript",path:path.join(build,path.basename(url.pathname))});
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({path:path.join(root,"public",url.pathname)});
    return route.fulfill({contentType:"text/html",body:`<!doctype html><meta charset="utf-8"><style>${css} *{transition:none!important;animation:none!important}</style><div id="root"></div><script src="/bundle.js"></script>`});
  });
  await page.goto("http://composer.test");
  const permission = page.locator("[data-permission-trigger]");
  const model = page.locator(".model-settings-control .model-settings-trigger");
  const add = page.getByTestId("composer-add-trigger");
  const more = page.locator("section button[popovertarget]");
  const input = page.locator("textarea.chat-composer-textarea");
  await permission.waitFor();
  await page.getByTestId("background-tasks-pill").waitFor();
  const resize = async (width,height,font) => {
    await page.setViewportSize({width,height});
    await page.evaluate(size => document.documentElement.style.setProperty("--ui-font-size",size+"px"),font);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  };
  const capture = async name => page.screenshot({path:path.join(captures,name+".png")});
  await resize(320,480,20);
  const draft = "multiline-".repeat(90);
  await input.fill(draft);
  await more.waitFor();
  const focused = locator => locator.evaluate(node => document.activeElement === node);
  const checkBounds = async (locator, name) => {
    const problem = await locator.evaluate(node => {
      const {left,top,right,bottom} = node.getBoundingClientRect();
      return (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1
        || node.scrollWidth > node.clientWidth + 1)
        ? {left,top,right,bottom,width:innerWidth,height:innerHeight,overflow:node.scrollWidth-node.clientWidth} : null;
    });
    assert.equal(problem,null,name+" overflows: "+JSON.stringify(problem));
  };
  const checkFocus = async (popup, name) => {
    const result = await popup.evaluate(panel => {
      const target = document.activeElement;
      if (!panel.contains(target)) return "no focus";
      const rect = target.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      if(rect.bottom <= bounds.top || rect.top >= bounds.bottom) return "focus is outside popup";
      const center = document.elementFromPoint(rect.left + rect.width / 2,
        (Math.max(rect.top,bounds.top) + Math.min(rect.bottom,bounds.bottom)) / 2);
      return target.contains(center) ? null : "another element covers the keyboard focus";
    });
    assert.equal(result,null,name);
  };
  const sizes = [[320,480,20],[480,320,20],[360,640,18],[640,480,20],[641,480,20],[720,480,20],
    [900,640,14],[900,640,32],[1280,800,48],[360,480,24],[320,480,24],[320,480,20]];
  const tasks = page.getByTestId("background-tasks-pill");
  const summary = page.locator("[data-run-changes-summary]");
  const menu = page.locator(".model-settings-popover");
  for (const [label,trigger,popup] of [
    ["permission",permission,menu],
    ["model",model,menu],
    ["add",add,page.locator(".composer-add-menu")],
    ["reply",more,page.locator("[popover]:popover-open")],
  ]) {
    await trigger.press("Enter");
    await popup.waitFor();
    if (label === "model") await page.locator(".model-settings-search input").fill("model");
    for (const [width,height,font] of sizes) {
      const key = label+"-"+width+"x"+height+"-"+font;
      await resize(width,height,font);
      await capture(key);
      await checkBounds(popup,key);
      await checkBounds(tasks,key+" background tasks");
      await checkBounds(summary,key+" run file changes");
      await checkBounds(page.locator(".chat-composer-footer"),key+" footer");
      const controls = page.locator(".chat-composer-footer :is(.model-settings-trigger, [aria-haspopup=listbox])");
      assert.ok(await controls.evaluateAll(buttons => buttons.length >= 3 && buttons.every(button =>
        button.clientHeight >= parseFloat(getComputedStyle(button).fontSize) &&
        button.scrollHeight <= button.clientHeight + 1)),key+" footer label clipped vertically");
      await checkFocus(popup,key);
      assert.equal(await input.inputValue(),draft);
      assert.equal(await tasks.evaluate(bar => {
        const dock = bar.parentElement;
        const summaryRow = dock.querySelector("[data-run-changes-summary]");
        const fontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const maxRowHeight = Math.max(42, 1.8 * fontSize + 10);
        return dock.scrollWidth <= dock.clientWidth
          && bar.clientHeight <= maxRowHeight
          && (!summaryRow || summaryRow.clientHeight <= maxRowHeight);
      }),true,key+" status line wraps");
      const triggerBounds = await trigger.boundingBox();
      const menuBounds = await popup.boundingBox();
      const gap = Math.max(triggerBounds.y - menuBounds.y - menuBounds.height,menuBounds.y - triggerBounds.y - triggerBounds.height);
      assert.ok(gap >= 6 && gap <= 10,key+" menu gap "+gap);
      if (label === "model") {
        await checkBounds(popup.locator(".model-settings-subview"),key+" filtered model choices");
        assert.equal(await popup.locator(".model-settings-provider").first().getAttribute("title"),"ModelProvider"+"Long".repeat(15));
      }
      if (label === "permission") {
        assert.equal(await popup.locator('button').evaluateAll(buttons => buttons.every((button,index) =>
          button.scrollHeight <= button.clientHeight + 1 &&
          (!index || button.getBoundingClientRect().top >= buttons[index-1].getBoundingClientRect().bottom))), true, key+" permission rows overlap");
      }
    }
    await page.keyboard.press(label === "model" ? "ArrowDown" : "End");
    if (label === "model") await page.keyboard.press("ArrowUp");
    await checkFocus(popup,label+" keyboard selection");
    const last = label === "model" ? popup.locator(".model-settings-choice").last() : popup.locator("button").last();
    assert.equal(await focused(last),true,label+" final item is reachable");
    await capture(label+"-keyboard-last");
    if (label === "reply") {
      await page.keyboard.press("Enter");
      await popup.waitFor({state:"hidden"});
      await page.waitForFunction(() => document.querySelector("textarea.chat-composer-textarea").value.includes("查看运行结果并检查最近一次提交的变更"));
    } else {
      await page.keyboard.press("Escape");
      await popup.waitFor({state:"hidden"});
      assert.equal(await focused(trigger),true,label+" returns keyboard focus");
    }
  }
  await capture("composer-320x480");
  assert.deepEqual(errors,[]);
});
