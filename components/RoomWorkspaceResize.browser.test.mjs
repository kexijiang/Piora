import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("room details share space with chat during dragging and restore preferred widths", { timeout: 180000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-room-resize-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {RoomWorkspace} from "@/components/RoomWorkspace";
const room={id:"11111111-1111-4111-8111-111111111111",name:"调整布局",projectRoot:"F:/fixture",coordination:{mode:"manual",coordinatorMemberId:"m",maxConcurrency:1},members:[{memberId:"m",profile:{name:"执行者",role:"worker",modelPolicy:{mode:"session"}},binding:{sessionId:"live",status:"ready"}}]};
const messages=Array.from({length:6},(_,i)=>({id:"msg"+i,seq:i+1,createdAt:Date.now(),author:{id:"user",kind:"user",name:"我"},content:"群聊消息 "+i,payload:{truncated:false,lineCount:1,byteLength:30}}));
const snapshot={type:"snapshot",room,messages,tasks:[],artifacts:[],runs:[],submissions:[]};
window.EventSource=class{constructor(){setTimeout(()=>{this.onopen?.();this.onmessage?.({data:JSON.stringify(snapshot)});},0)}addEventListener(){}close(){}};
window.fetch=async(url,init)=>{
  const fixture=window.roomSendFixture;
  if (!fixture || !new URL(url,location.href).pathname.endsWith('/messages')) return Response.json(snapshot);
  if (init?.method !== 'POST') return Response.json({...snapshot,messages:[...messages,...fixture.messages],submissions:fixture.submissions});
  const input=JSON.parse(init.body);
  fixture.requests.push(input);
  const status=await new Promise(resolve=>{fixture.respond=resolve});
  if (status === 'network-error') throw new Error('Connection lost');
  const message=fixture.messages.find(item=>item.clientPromptId===input.clientPromptId) ?? {
    ...messages[0],id:input.clientPromptId,seq:messages.length+fixture.messages.length+1,clientPromptId:input.clientPromptId,content:input.content,
  };
  fixture.messages=[...fixture.messages.filter(item=>item.id!==message.id),message];
  const submission={clientPromptId:input.clientPromptId,messageId:message.id,roomId:room.id,status,intent:input.intent,targetMemberIds:[],commandIds:[],createdAt:message.createdAt,updatedAt:++fixture.version};
  fixture.submissions=[...fixture.submissions.filter(item=>item.clientPromptId!==input.clientPromptId),submission];
  return Response.json({message,submission},{status:201});
};
function App(){const [width,setWidth]=useState(1200);window.setFixtureWidth=setWidth;return <I18nProvider><div id="fixture" style={{width,maxWidth:"100%",height:"100vh"}}><RoomWorkspace initialRoom={room} onRoomDeleted={()=>{}} onOpenBrowser={()=>{}}/></div></I18nProvider>}
createRoot(document.getElementById("root")).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + (await readFile(path.join(repo, "components/RoomWorkspace.module.css"), "utf8")).replace(/:global\(([^)]+)\)/gu, "$1");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
    const errors = [];
    page.on("pageerror", (error) => { errors.push(error.message); t.diagnostic(error.stack); });
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.route("https://room-resize.test/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}body{margin:0;height:100vh;overflow:hidden;font-family:var(--ui-font-family)}</style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    const details = page.locator(".room-workspace-details");
    const separator = page.getByRole("separator", { name: "调整群聊正文与详情面板宽度", exact: true });
    const width = async (locator) => (await locator.boundingBox()).width;
    const waitWidth = async (expected) => page.waitForFunction((value) => Math.abs(document.querySelector(".room-workspace-details").getBoundingClientRect().width - value) < 1, expected);
    const openResults = async () => { await page.getByRole("button", { name: "成果", exact: true }).click(); await separator.waitFor(); };
    const drag = async (delta, beforeRelease) => {
      const box = await separator.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + delta, box.y + 100, { steps: 8 });
      if (beforeRelease) await beforeRelease();
      await page.mouse.up();
    };
    await page.goto("https://room-resize.test/");
    await openResults();
    await waitWidth(324);
    const chatWidth = await width(page.locator(".conversation"));
    await drag(-180, async () => {
      await waitWidth(504);
      assert.ok(Math.abs(await width(page.locator(".conversation")) - (chatWidth - 180)) < 1);
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-room-details-width")), null);
    });
    assert.equal(await page.evaluate(() => localStorage.getItem("pi-room-details-width")), "504");
    await page.getByRole("button", { name: "成员", exact: true }).click();
    await waitWidth(504);
    await page.getByRole("button", { name: "任务", exact: true }).click();
    await waitWidth(504);
    await separator.dblclick(); await waitWidth(324);
    await separator.focus(); await page.keyboard.press("ArrowLeft"); await waitWidth(336);
    await page.keyboard.press("Home"); await waitWidth(260);
    await page.keyboard.press("End"); await waitWidth(800);
    await drag(240); await waitWidth(560);
    await page.reload(); await openResults(); await waitWidth(560);
    await page.evaluate(() => window.setFixtureWidth(760)); await waitWidth(360);
    assert.equal(await page.evaluate(() => localStorage.getItem("pi-room-details-width")), "560");
    await page.evaluate(() => window.setFixtureWidth(640));
    await details.getByRole("heading", { name: "成果", exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector(".room-workspace-details")?.getAttribute("role") === "dialog");
    assert.equal(await separator.count(), 0);
    assert.ok(await width(page.locator(".conversation")) > 560);
    await page.evaluate(() => window.setFixtureWidth(1200)); await separator.waitFor(); await waitWidth(560);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector(".room-workspace-details")?.getAttribute("role") === "dialog");
    assert.equal(await separator.count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 1440, height: 1000 }); await separator.waitFor(); await waitWidth(560);
    await separator.focus(); await page.keyboard.press("Enter"); await waitWidth(324);
    await page.getByRole("button", { name: "选择群成员", exact: true }).click();
    await page.getByRole("option").filter({hasText:"执行者"}).click();
    assert.match(await page.locator("textarea").inputValue(), /@执行者/);
    await page.getByRole("button", { name: "成果", exact: true }).click();
    await page.setViewportSize({ width: 3840, height: 1600 });
    await page.evaluate(() => window.setFixtureWidth(3600));
    const column = page.getByRole("separator", {name: "调整群聊正文宽度", exact:true});
    await column.focus(); await page.keyboard.press("End");
    assert.ok(Number(await column.getAttribute("aria-valuenow")) > 3200);
    await page.evaluate(() => window.setFixtureWidth(2000));
    await page.waitForFunction(() => Number(document.querySelector('[aria-label="调整群聊正文宽度"]').getAttribute("aria-valuenow")) < 2000);
    assert.equal(await page.evaluate(() => localStorage.getItem("pi-room-column-width:ratio")), "1");
    assert.deepEqual(errors, []);

    await t.test("an unaddressed send stays pending until its receipt, and retry keeps the original ID", async () => {
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.reload();
      await page.evaluate(() => { window.roomSendFixture = { requests: [], messages: [], submissions: [], version: 0 }; });
      const composer = page.locator(".room-workspace-composer");
      const draft = composer.locator("textarea");
      const status = composer.getByRole("status");
      const retry = composer.getByRole("button", { name: "重试发送", exact: true });
      const unconfirmed = composer.getByText("尚未确认送达，可重试发送", { exact: true });
      const content = "没有指定成员的群消息";
      await draft.fill(content);
      await composer.getByRole("button", { name: "发送", exact: true }).click();
      await page.waitForFunction(() => window.roomSendFixture.requests.length === 1);
      assert.equal(await status.innerText(), "正在发送…");
      assert.equal(await retry.count(), 0);
      assert.equal(await unconfirmed.count(), 0);
      await page.evaluate(() => window.roomSendFixture.respond("accepted"));
      await status.getByText("已保存到群聊，正在处理").waitFor();
      await page.getByText(content, { exact: true }).waitFor();
      assert.equal(await unconfirmed.count(), 0);

      await page.evaluate(() => {
        const fixture = window.roomSendFixture;
        fixture.submissions = [{ ...fixture.submissions[0], updatedAt: ++fixture.version, status: "error", error: "成员暂时不可用" }];
        window.dispatchEvent(new Event("online"));
      });
      await composer.getByText("已保存到群聊，处理失败", { exact: true }).waitFor();
      await composer.getByText("成员暂时不可用", { exact: true }).waitFor();
      assert.equal(await unconfirmed.count(), 0);
      await retry.click();
      await page.waitForFunction(() => window.roomSendFixture.requests.length === 2);
      assert.equal(await status.innerText(), "正在发送…");
      assert.equal(await retry.count(), 0);
      await page.evaluate(() => window.roomSendFixture.respond("delivered"));
      await status.getByText("已送达").waitFor();
      assert.equal(await page.getByText(content, { exact: true }).count(), 1);
      const requests = await page.evaluate(() => window.roomSendFixture.requests);
      assert.deepEqual(requests[0].mentions, []);
      assert.deepEqual(requests[1], requests[0]);

      await draft.fill("网络中断时要保留的消息");
      await composer.getByRole("button", { name: "发送", exact: true }).click();
      await page.waitForFunction(() => window.roomSendFixture.requests.length === 3);
      assert.equal(await unconfirmed.count(), 0);
      await page.evaluate(() => window.roomSendFixture.respond("network-error"));
      await unconfirmed.waitFor();
      assert.equal(await draft.inputValue(), "网络中断时要保留的消息");
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-room-resize-"));
    await rm(directory, { recursive: true, force: true });
  }
});
