import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const root = path.resolve(import.meta.dirname, "../..");

// Only the HTTP responses are fixtures. Exercise the real preview hook,
// projection, virtualization, workflow inspector and keyboard handling.
test("browser activity has one visible frame consumer across chat, zoom, workflow and handoff", { timeout: 120000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-browser-activity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(directory, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
  await writeFile(path.join(directory, "entry.tsx"), `
import {useState,useRef,useLayoutEffect} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {useGlobalKeyboardShortcuts,registerAbortHandler} from "@/hooks/useKeyboardShortcuts";
import {BrowserPreviewScope} from "@/components/browser-preview/BrowserActivityCard";
import {refreshBrowserPreview} from "@/lib/browser/preview-signals";
import {useLaboratorySettings} from "@/hooks/useLaboratorySettings";
import {ChatHistory} from "@/components/ChatHistory";
import {TurnFlow} from "@/components/workflow/TurnFlow";
window.requests=[];window.aborts=0;
window.liveUrls=new Set();window.maxConsumers=0;
const make=URL.createObjectURL,revoke=URL.revokeObjectURL;
URL.createObjectURL=blob=>{
  const url=make(blob);
  if(blob.type==="image/jpeg")window.liveUrls.add(url);
  return url;
};
URL.revokeObjectURL=url=>{ window.liveUrls.delete(url);revoke(url); };
const canvas=document.createElement("canvas");
canvas.width=640;canvas.height=400;
const ctx=canvas.getContext("2d");
ctx.fillStyle="#fbf9f7";ctx.fillRect(0,0,640,400);
ctx.fillStyle="#462d75";ctx.fillRect(0,0,640,72);
ctx.font="bold 28px Arial";ctx.fillStyle="white";ctx.fillText("Studio",32,44);
for(let i=0;i<6;i++){ctx.fillStyle=["#eab4a2","#adc0db","#a1d1c0"][i%3];ctx.fillRect(32+196*(i%3),108+138*Math.floor(i/3),182,122)}
const image=new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg"));
const originalFetch=window.fetch;
window.fetch=async (input,init)=>{
  if(!String(input).startsWith("/api/agent/fixture/browser-preview")) return originalFetch(input,init);
  const {phase,showing,backend,allowed}=window.options;
  if(input.endsWith("/control")){
    const {action}=JSON.parse(init.body);
    window.show({phase:action==="take"?"human":"rechecking"});
    return new Response(null,{status:204});
  }
  if(input.endsWith("/frame")){
    window.requests.push(init.headers["X-Preview-Size"]);
    if(window.holdSize===init.headers["X-Preview-Size"]) await new Promise(resolve=>window.releaseFrame=()=>{
      window.releaseFrame=window.holdSize=null;resolve();
    });
    return new Response(await image,{headers:{"Content-Type":"image/jpeg","X-Preview-Page":"page","X-Preview-Id":"p"}});
  }
  const canShow=phase==="active" || phase==="idle";
  return allowed ? Response.json({previewId:"p",runId:"run",pageToken:"page",toolCallId:"b",callIds:["a","b"],
    steps:2,phase,action:"scroll",host:"studio.example.test",backend,showing,
    canPreview:canShow&&!showing,canTakeOver:canShow&&backend==="desktop"}) : new Response(null,{status:204});
};
new MutationObserver(()=>{
  window.maxConsumers=Math.max(window.maxConsumers,document.querySelectorAll("[data-browser-preview-frame]").length);
}).observe(document.body,{childList:true,subtree:true});
const stop=()=>window.aborts++;
registerAbortHandler(stop);
const messages=[{role:"user",content:"Browse",clientPromptId:"prompt"}];
for(const [id,action] of [["a","open"],["b","scroll"]]){
  messages.push({role:"assistant",content:[{type:"toolCall",toolName:"browser",toolCallId:id,input:{text:"PRIVATE_INPUT",action}}]},
    {role:"toolResult",toolName:"browser",toolCallId:id,details:{browserPreview:{v:1,action}},content:[{type:"text",text:"PRIVATE_RESULT"}]});
}
const ids=messages.map((_,i)=>String(i));
const firstStep=messages.slice(0,3),firstIds=ids.slice(0,3);
function Fixture(){
  useGlobalKeyboardShortcuts();
  const [options,setOptions]=useState({phase:"active",allowed:true,visible:true,running:true,backend:"desktop",flow:false});
  window.options=options;
  window.laboratory=useLaboratorySettings();
  useLayoutEffect(()=>{refreshBrowserPreview("fixture")},
    [options.phase,options.showing,options.backend,options.allowed]);
  window.show=patch=>setOptions(before=>({...before,...patch}));
  const scroll=useRef(null), user=useRef(null), pending=useRef(false), history=useRef(null);
  return <I18nProvider>
    <BrowserPreviewScope {...options} stop={stop}>
      <TurnFlow enabled open={options.flow} onChange={flow=>window.show({flow})} messages={messages} entryIds={ids}
        active={options.running} sessionId="fixture" phase="running">
        <div id="scroll" ref={scroll} style={{height:"100%",overflow:"auto"}}>
          <ChatHistory messages={options.firstOnly?firstStep:messages} sessionId="fixture" entryIds={options.firstOnly?firstIds:ids} visible={options.visible} busy={options.running}
            streaming={false} lastUserMsgRef={user} pendingScrollToUserRef={pending} scrollContainer={scroll} handleRef={history}/>
          <div style={{height:options.space?1800:0}}/>
        </div>
      </TurnFlow>
    </BrowserPreviewScope>
  </I18nProvider>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);`);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"),
    output: { path: directory, filename: "bundle.js", publicPath: "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(root, "node_modules"), "node_modules"],
      alias: { "@": root } },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") },
      { test: /\.css$/, use: path.join(directory, "css.cjs") },
    ] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() =>
    error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
  const css = (await Promise.all(["node_modules/tailwindcss/preflight.css", "app/globals.css",
    ...["TurnFlow", "FlowDetails", "FlowViewport"].map(name => "components/workflow/" + name + ".module.css"),
    "components/browser-preview/BrowserActivityCard.module.css"].map(file => readFile(path.join(root, file), "utf8"))))
    .join("\n").replace(/^@import.*$/gm, "");
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, locale: "zh-CN" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const settings = { planGoalEnabled: false, intelligentUiEnabled: false, turnFlowEnabled: true,
    designToHarmonyEnabled: false, browserPreviewEnabled: true };
  await page.route("http://preview.test/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/settings/laboratory") {
      const request = route.request();
      if (request.method() === "PUT") {
        const patch = request.postDataJSON();
        assert.deepEqual(Object.keys(patch), ["browserPreviewEnabled"]);
        assert.equal(typeof patch.browserPreviewEnabled, "boolean");
        settings.browserPreviewEnabled = patch.browserPreviewEnabled;
      } else assert.equal(request.method(), "GET");
      return route.fulfill({ json: settings });
    }
    if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(url.pathname))) });
    if (url.pathname !== "/") return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><style>' + css +
      '#root{height:100vh;display:flex;flex-direction:column;background:var(--bg)} #scroll{padding:12px;flex:1}</style><div id="root"></div><script src="/bundle.js"></script>' });
  });
  await page.goto("http://preview.test/");
  const card = page.locator("[data-browser-preview]");
  const image = page.locator("[data-browser-preview-frame]");
  const dialog = page.locator("[data-browser-preview-dialog]");
  const show = patch => page.evaluate(patch => window.show(patch), patch);
  const setPreview = async enabled => {
    assert.equal(await page.evaluate(value => window.laboratory.setBrowserPreviewEnabled(value), enabled), true);
    assert.equal(settings.browserPreviewEnabled, enabled);
    await page.waitForFunction(value => window.laboratory.browserPreviewEnabled === value, enabled);
  };
  const idle = async () => {
    await page.waitForFunction(() => window.liveUrls.size === 0).catch(async error => {
      t.diagnostic(JSON.stringify(await page.evaluate(() => ({
        live: window.liveUrls.size, requests: window.requests, scroll: document.querySelector("#scroll").scrollTop,
        rect: document.querySelector("[data-browser-preview]")?.getBoundingClientRect(),
      }))));
      throw error;
    });
    const count = await page.evaluate(() => window.requests.length);
    await page.waitForTimeout(650); // More than one 500 ms thumbnail poll.
    assert.equal(await page.evaluate(() => window.requests.length), count);
  };
  await page.locator(".tool-call-card").first().waitFor();
  await page.waitForFunction(() => window.laboratory.ready);
  assert.equal(await page.evaluate(() => window.laboratory.browserPreviewEnabled), true);
  await image.waitFor();
  assert.equal(await card.count(), 1, "a fresh profile shows the preview without a toggle");
  await setPreview(false);
  await idle();
  assert.equal(await card.count(), 0, "turning the feature off hides the preview");
  assert.equal(await page.evaluate(() => window.maxConsumers), 1);
  await page.reload();
  await page.waitForFunction(() => window.laboratory?.ready);
  assert.equal(await page.evaluate(() => window.laboratory.browserPreviewEnabled), false);
  await idle();
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  assert.equal(await card.count(), 0, "a saved opt-out survives reload");
  await show({ allowed: false });
  await page.waitForFunction(() => !window.options.allowed);
  await setPreview(true);
  await idle();
  assert.equal(await card.count(), 0, "no preview from tool name alone");
  await show({ allowed: true, firstOnly: true });
  await image.waitFor();
  assert.equal(await card.count(), 1);
  assert.match(await card.innerText(), /正在滚动页面/);
  assert.doesNotMatch(await card.innerText(), /PRIVATE/);
  assert.equal(await page.evaluate(() => window.requests.at(-1)), "card");
  const expand = page.locator("[data-browser-preview-expand]");
  const tools = page.locator(".tool-call-card");
  assert.equal(await tools.count(), 1);
  const origin = await expand.boundingBox();
  await page.evaluate(() => {
    window.holdSize = "expanded";
    document.querySelector("[data-browser-preview-expand]").addEventListener("click", event => {
      window.clickedFrame = event.currentTarget.querySelector("img");
    }, {once:true});
    // Sample the actual compositor animation at fixed progress, independent of
    // CI frame rate. Keep it running normally after taking the measurements.
    window.zooms = [];
    const seen = new WeakSet();
    new MutationObserver(() => {
      const screen = document.querySelector("[data-browser-preview-dialog] img")?.closest("button");
      for (const animation of screen?.getAnimations() ?? []) {
        if (seen.has(animation)) continue;
        seen.add(animation);
        const previous = animation.currentTime;
        window.zooms.push([0, .5, 1].map(progress => {
          animation.currentTime = animation.effect.getTiming().duration * progress;
          return screen.getBoundingClientRect().toJSON();
        }));
        animation.currentTime = previous;
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-closing"] });
  });
  await expand.click();
  await dialog.locator("img").waitFor();
  assert.equal(await image.count(), 1);
  await page.waitForFunction(() => !!window.releaseFrame);
  const [small, middle, large] = await page.evaluate(() => window.zooms[0]);
  assert.ok(Math.abs(small.y - origin.y) < 1 && Math.abs(small.height - origin.height) < 1);
  assert.ok(Math.abs(small.x + small.width / 2 - origin.x - origin.width / 2) < 1);
  assert.ok(small.width < middle.width && middle.width < large.width);
  assert.ok(Math.abs(large.x + large.width / 2 - 560) < 1);
  assert.ok(await image.evaluate(img => img === window.clickedFrame && img.naturalWidth > 0 && window.liveUrls.has(img.src)),
    "keep the decoded thumbnail until the large frame arrives");
  await page.evaluate(() => window.releaseFrame());
  await show({ firstOnly: false });
  await tools.nth(1).waitFor();
  const moved = await expand.boundingBox();
  const latest = await tools.last().boundingBox();
  assert.ok(moved.y > origin.y && (await card.boundingBox()).y >= latest.y + latest.height);
  assert.equal(await dialog.count(), 1, "moving the preview does not close it");
  await show({ phase: "starting" });
  await image.waitFor({state:"detached"});
  assert.equal(await dialog.count(), 1);
  await show({ phase: "idle" });
  await dialog.locator("img").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const [full, shrinking, returned] = await page.evaluate(() => window.zooms[1]);
  assert.ok(full.width > shrinking.width && shrinking.width > returned.width);
  assert.ok(Math.abs(returned.y - moved.y) < 1, "return to the new location of the thumbnail");
  assert.equal(await page.evaluate(() => window.aborts), 0);
  assert.equal(await expand.evaluate(node => node === document.activeElement), true);
  await page.locator("[data-browser-preview-toggle]").click();
  await idle();
  await page.locator("[data-browser-preview-toggle]").click();
  await image.waitFor();
  await show({ phase: "active", showing: true });
  await idle();
  assert.match(await card.innerText(), /已在右侧打开/);
  await show({ showing: false });
  await image.waitFor();
  await setPreview(false);
  await idle();
  assert.equal(await card.count(), 0);
  assert.equal(await image.count(), 0);
  assert.equal(await card.locator("[data-browser-preview-take]").count(), 0);
  await setPreview(true);
  await image.waitFor();
  await show({ space: true });
  await page.waitForFunction(() => document.querySelector("#scroll").scrollHeight > 1800);
  await image.waitFor();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.locator("#scroll").evaluate(node => node.scrollTop = node.scrollHeight);
  await page.waitForFunction(() => document.querySelector("[data-browser-preview]").getBoundingClientRect().bottom < 0);
  await idle();
  await page.locator("#scroll").evaluate(node => node.scrollTop = 0);
  await image.waitFor();
  await show({ visible: false });
  await idle();
  assert.equal(await image.count(), 0);
  await show({ visible: true, space: false });
  await image.waitFor();
  await page.locator("[data-flow-toggle]").click();
  await idle();
  const nodes = page.locator('[data-flow-kind="tool"]');
  await nodes.first().click();
  await page.locator("[data-flow-details]").waitFor();
  assert.doesNotMatch(await page.locator("[data-turn-flow]").innerText(), /PRIVATE/);
  assert.equal(await image.count(), 0, "older step cannot attach to live page");
  await nodes.last().click();
  await page.locator("[data-flow-details] img[data-browser-preview-frame]").waitFor();
  assert.equal(await page.evaluate(() => window.requests.at(-1)), "card");
  await show({ flow: false });
  await expand.click();
  await dialog.locator("[data-browser-preview-take]").click();
  await page.locator('[data-browser-preview="human"]').waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await image.count(), 0);
  await page.locator("[data-browser-preview-return]").click();
  await page.locator('[data-browser-preview="rechecking"]').waitFor();
  await show({ phase: "active" });
  await card.locator("[data-browser-preview-take]").click();
  await page.locator('[data-browser-preview="human"]').waitFor();
  await setPreview(false);
  await idle();
  await page.locator("[data-browser-preview-return]").click();
  await page.waitForFunction(() => window.options.phase === "rechecking");
  await card.waitFor({ state: "detached" });
  await idle();
  assert.equal(await image.count(), 0);
  await setPreview(true);
  await page.locator('[data-browser-preview="rechecking"]').waitFor();
  await show({ phase: "private" });
  await card.waitFor({ state: "detached" });
  await show({ phase: "active", backend: "playwright" });
  await page.setViewportSize({ width: 375, height: 650 });
  await image.waitFor();
  assert.equal(await card.locator("[data-browser-preview-take]").count(), 0);
  assert.ok(await card.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expand.click();
  await dialog.locator("img").waitFor();
  assert.ok(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth && !el.getAnimations({subtree:true}).length));
  await dialog.getByRole("button", { name: "缩小浏览器预览" }).click();
  await dialog.waitFor({state:"detached"});
  await expand.click();
  await show({ phase: "private" });
  await dialog.waitFor({state:"detached"});
  await idle();
  await show({ phase: "active" });
  await image.waitFor();
  await show({ running: false });
  await page.locator('[data-browser-preview="history"]').waitFor();
  await idle();
  assert.equal(await image.count(), 0);
  await page.locator("[data-browser-preview-steps]").click();
  await tools.nth(1).waitFor();
  assert.equal(await tools.count(), 2);
  assert.equal(await page.evaluate(() => window.maxConsumers), 1);
  assert.deepEqual(errors, []);
});
