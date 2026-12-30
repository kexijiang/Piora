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
import {useChatColumnFill} from "@/hooks/useChatColumnFill";
import {ConfirmationHost} from "@/components/ConfirmDialog";
import {RoomWorkspace} from "@/components/RoomWorkspace";
import {createRoomChatProfile} from "@/lib/team-agent-templates";
const room={id:"11111111-1111-4111-8111-111111111111",name:"调整布局",projectRoot:"F:/fixture",
  workspace:{mode:"managed",path:"F:/fixture",label:"共享"},coordination:{mode:"manual",coordinatorMemberId:"m",maxConcurrency:1,leaseDurationMs:60000},
  members:[{memberId:"m",profile:createRoomChatProfile({name:"执行者",role:"worker"}),binding:{sessionId:"live",status:"ready",cwd:"F:/fixture"}}]};
const messages=Array.from({length:6},(_,i)=>({id:"msg"+i,seq:i+1,createdAt:Date.now(),author:{id:"user",kind:"user",name:"我"},content:"群聊消息 "+i,payload:{truncated:false,lineCount:1,byteLength:30}}));
if(location.search === "?conversation" || location.search === "?welcome"){
  room.name="设计小组";
  const people=["知夏","林川","小满"];
  room.members=people.map((name,i)=>({memberId:i?"member"+i:"m",profile:createRoomChatProfile({name,role:["planner","worker","reviewer"][i]}),binding:{sessionId:"session"+i,status:"ready",cwd:"F:/fixture"}}));
  messages.length=0;
  if(location.search==="?conversation") {
    const text=["周末的城市漫步活动，大家觉得从哪里出发好？","我建议从旧邮局出发，沿着梧桐路走到河边。全程约两公里，适合边走边拍。","那就定在老邮局。路上能安排一次休息吗？","可以。走到一半正好有家临河的咖啡店，留二十分钟休息，最后去看落日。"];
    text.forEach((content,i)=>messages.push({id:"chat"+i,seq:i+1,kind:"chat",createdAt:new Date(2026,11,12,15,24+i).valueOf(),
      author:i%2?{id:"session"+(i===1?0:1),kind:"session",memberId:i===1?"m":"member1",name:i===1?"知夏":"林川"}:{id:"user",kind:"user",name:"我"},
      content,payload:{truncated:false,lineCount:1,byteLength:content.length*3}}));
  }
}
const audit=n=>({id:"change-"+n,roomId:room.id,createdAt:1000+n,summary:"修改说明 "+n});
const snapshot={type:"snapshot",room,messages,tasks:[],artifacts:[],runs:[],submissions:[],audit:[1,2,3,4,5,6].map(audit)};
window.EventSource=class{constructor(){
  const send=frame=>this.onmessage?.({data:JSON.stringify(frame)});
  window.change=n=>send({type:"audit",audit:audit(n)});
  window.catchup=ids=>send({type:"catchup",room,audit:ids.map(audit)});
  window.syncRoom=patch=>send({type:"room",room:{...room,...patch}});
  window.reactToMessage=id=>send({type:"reaction",roomId:room.id,messageId:id,reactionRevision:5,
    reactions:Object.fromEntries(["👍","✅","🎉"].map(emoji=>[emoji,[{actorKind:"session",actorName:"知夏"}]]))});
  setTimeout(()=>{this.onopen?.();send(snapshot)},0);
}addEventListener(){}close(){}};
window.missingSession=[];
window.fetch=async(url,init)=>{
  const target=new URL(url,location.href);
  if(target.pathname==="/api/rooms/"+room.id&&init?.method==="POST"){
    const body=JSON.parse(init.body);
    if(body.action==="update_member" && body.sessionId==="live" && body.memberId==="m" && body.expectedRevision===room.members[0].profile.revision){
      window.memberPolicy=body.modelPolicy;
      const profile=room.members[0].profile;
      room.members=[{...room.members[0],profile:{...profile,modelPolicy:body.modelPolicy,revision:profile.revision+1}}];
      return Response.json({room});
    }
  }
  if(target.pathname.endsWith("/agents/m/context")&&init?.method==="POST"){
    const body=JSON.parse(init.body);
    if(body.sessionId!=="live"||body.expectedRevision!==room.members[0].profile.revision)return Response.json({},{status:409});
    if(body.mode==="model")return Response.json({error:{message:"502: HTTP 413 Payload Too Large: input too long"}},{status:502});
    window.contextMode=body.mode;
    return Response.json({ok:true});
  }
  if(target.pathname==="/api/rooms/"+room.id&&!target.searchParams.has("sessionId")){
    window.missingSession.push(url);
    return Response.json({error:{message:"sessionId is required."}},{status:400});
  }
  if(init?.method==="DELETE"){
    window.deletedUrl=url;
    return window.rejectDelete?Response.json({error:{message:"暂时无法删除"}},{status:409}):Response.json({success:true});
  }
  if(target.pathname==="/api/sessions")return Response.json({sessions:[{id:"other",name:"备选会话",cwd:"F:/fixture"}]});
  if(target.pathname==="/api/models")return Response.json({modelList:[{provider:"sample",id:"available-model"}],thinkingLevels:{"sample:available-model":["low","medium","high"]}});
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
function App(){const [width,setWidth]=useState(1200);window.setFixtureWidth=setWidth;window.setChatColumnFill=useChatColumnFill().setFill;return <I18nProvider><ConfirmationHost/><div id="fixture" style={{width,maxWidth:"100%",height:"100vh"}}><RoomWorkspace initialRoom={room} onRoomDeleted={id=>{window.deletedRoom=id}} onOpenBrowser={()=>{}}/></div></I18nProvider>}
createRoot(document.getElementById("root")).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + await readFile(path.join(repo, "components/ConfirmDialog.module.css"), "utf8")
      + await readFile(path.join(repo, "components/RoomSettingsDialog.module.css"), "utf8")
      + await readFile(path.join(repo, "components/room-chat/RoomMemberCard.module.css"), "utf8")
      + (await readFile(path.join(repo, "components/RoomWorkspace.module.css"), "utf8")).replace(/:global\(([^)]+)\)/gu, "$1")
      + await readFile(path.join(repo, "components/RoomComposer.module.css"), "utf8");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
    const errors = [];
    page.on("console", message => {
      if (message.type() === "error" && message.text().includes("two children with the same key")) errors.push(message.text());
    });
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
    const remove = page.locator(".room-workspace-header").getByRole("button", { name: "删除群聊" });
    const confirm = page.getByRole("dialog", { name: "删除群聊" });
    const snapshot = async name => {
      if (process.env.PIORA_ROOM_SNAPSHOTS) await page.locator("#fixture").screenshot({ path: path.join(process.env.PIORA_ROOM_SNAPSHOTS, name + ".png") });
    };
    await page.setViewportSize({width:1120,height:760});
    await page.goto("https://room-resize.test/?welcome");
    await page.locator(".emptyState").getByRole("button",{name:/知夏/}).click();
    assert.match(await page.locator(".composer textarea").inputValue(), /知夏/);
    await snapshot("welcome");
    await page.goto("https://room-resize.test/?conversation");
    await page.getByText(/临河的咖啡店/).first().waitFor();
    await t.test("the group column edge tracks dragging and fill preserves the saved width", async () => {
      const handle = page.locator('[data-resize-handle="room-column"]');
      const messages = page.locator(".messageInner");
      const expectWidth = async expected => {
        await page.waitForFunction(value => document.querySelector(".messageInner")?.offsetWidth === value, expected);
        assert.equal(await width(page.locator(".composerWrap")), expected);
      };
      await page.setViewportSize({width:1920,height:850});
      await page.evaluate(() => window.setFixtureWidth(1920));
      await expectWidth(1040);
      await page.locator(".dayStamp").click();
      assert.equal(await page.locator(".columnHint").count(), 0);
      await page.locator(".messages").click({position:{x:100,y:100}});
      await page.getByRole("status").filter({hasText:"拖动消息列右边缘"}).waitFor();
      await snapshot("room-column-width");
      const edge = await handle.boundingBox();
      const box = await messages.boundingBox();
      assert.equal(edge.x, box.x + box.width);
      await page.mouse.move(edge.x + 6, edge.y + 90);
      await page.mouse.down();
      await page.mouse.move(edge.x + 106, edge.y + 90, {steps:5});
      await page.mouse.up();
      await expectWidth(1240);
      assert.equal((await handle.boundingBox()).x, edge.x + 100);
      await page.evaluate(() => window.setChatColumnFill(true));
      await expectWidth(1872);
      assert.equal(await handle.count(), 0);
      assert.equal(await page.locator(".columnHint").count(), 0);
      await page.reload();
      await page.getByText(/临河的咖啡店/).first().waitFor();
      await page.evaluate(() => window.setFixtureWidth(1920));
      await expectWidth(1872);
      await page.evaluate(() => window.setChatColumnFill(false));
      await expectWidth(1240);
      await handle.dblclick();
      await expectWidth(1040);
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-room-column-width:ratio")), null);
      await page.evaluate(() => window.setFixtureWidth(900));
      await expectWidth(852);
      await page.evaluate(() => window.setFixtureWidth(1200));
      await page.setViewportSize({width:1120,height:760});
    });
    const own = page.locator('[data-room-message="chat2"] .bubble');
    const reply = page.locator('[data-room-message="chat3"] .assistantBody');
    assert.ok((await own.boundingBox()).x > (await reply.boundingBox()).x + 120);
    const header = page.locator(".room-workspace-header");
    const stack = header.getByRole("button", { name: "成员", exact: true });
    const faces = stack.locator("[data-identity-tone]");
    assert.equal(await faces.count(), 3);
    assert.equal(await faces.nth(1).getAttribute("data-identity-tone"), await page.locator('[data-room-message="chat3"] [data-identity-tone]').getAttribute("data-identity-tone"));
    assert.equal(await page.locator(".dayStamp").count(), 1);
    assert.ok(await own.evaluate(el => getComputedStyle(el).backgroundImage.includes("gradient")));
    assert.ok(await reply.evaluate(el => {
      const style = getComputedStyle(el);
      return style.backgroundColor !== "rgba(0, 0, 0, 0)" && el.offsetWidth < el.parentElement.offsetWidth;
    }), "short replies get a content-sized bubble");
    await stack.click();
    await details.getByRole("heading", { name: "成员", exact: true }).waitFor();
    assert.equal(await page.locator('[data-resize-handle="room-column"]').count(), 0);
    await stack.click();
    await details.waitFor({ state: "hidden" });
    const composer = page.locator(".composer");
    const input = composer.locator("textarea");
    const initialHeight = (await composer.boundingBox()).height;
    assert.ok(initialHeight < 65);
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("test");
    assert.equal(await input.inputValue(), "第一行\ntest");
    assert.ok((await composer.boundingBox()).height > initialHeight + 12);
    await input.fill("");
    await input.blur();
    assert.equal((await composer.boundingBox()).height, initialHeight);
    await page.mouse.move(1, 1);
    await snapshot("conversation");
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await snapshot("conversation-dark");
    await page.setViewportSize({width:390,height:820});
    await snapshot("conversation-narrow");
    await page.setViewportSize({ width: 320, height: 740 });
    for (const id of ["chat2", "chat3"]) {
      await page.evaluate(id => window.reactToMessage(id), id);
      const message = page.locator(`[data-room-message="${id}"]`);
      await message.locator(".reactionPill").nth(2).waitFor();
      const add = message.getByRole("button", { name: "添加表情" });
      await add.focus();
      assert.equal(await add.evaluate(el => getComputedStyle(el).opacity), "1");
      await add.press("Enter");
      const picker = message.getByRole("menu");
      assert.equal(await picker.getByRole("menuitem").count(), 8);
      assert.ok(await picker.evaluate(el => [...el.children].every(item => {
        const r = item.getBoundingClientRect();
        return item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })), "all reactions stay reachable beside an existing group of reactions");
      await add.press("Enter");
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("https://room-resize.test/");
    await remove.waitFor();
    await page.locator('[data-room-message="msg5"]').waitFor();
    await snapshot("chat");
    if (process.env.PIORA_ROOM_SNAPSHOTS) {
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await snapshot("night");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
    }
    for (const size of [800, 670, 390, 320]) {
      await page.evaluate(size => window.setFixtureWidth(size), size);
      await page.waitForFunction(size => document.querySelector("#fixture").offsetWidth === size, size);
      assert.ok(await remove.evaluate(button => button.getBoundingClientRect().right <= document.querySelector("#fixture").getBoundingClientRect().right));
      assert.ok(await page.locator(".room-workspace-header").evaluate(header => header.scrollWidth <= header.clientWidth));
      if (size === 390) await snapshot("compact");
    }
    await remove.click();
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /调整布局.*永久删除/u);
    assert.match(await confirm.innerText(), /专属的成员会话会归档，其他会话不受影响/u);
    await page.waitForFunction(() => document.activeElement?.textContent === "取消");
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.deletedUrl), undefined);
    await page.evaluate(() => { window.rejectDelete = true; });
    await remove.click();
    await confirm.getByRole("button", { name: "删除群聊" }).click();
    await page.getByText("暂时无法删除").waitFor();
    assert.equal(await page.evaluate(() => window.deletedRoom), undefined);
    await page.evaluate(() => { window.rejectDelete = false; });
    await remove.click();
    await confirm.getByRole("button", { name: "删除群聊" }).click();
    await page.waitForFunction(() => window.deletedRoom);
    assert.equal(await page.evaluate(() => window.deletedUrl), "/api/rooms/11111111-1111-4111-8111-111111111111?sessionId=live");
    assert.equal(await page.evaluate(() => window.deletedRoom), "11111111-1111-4111-8111-111111111111");
    await page.reload();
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
    const usageTitle = details.locator(".usageSection h4");
    await usageTitle.waitFor();
    assert.equal(await usageTitle.evaluate(el => getComputedStyle(el).borderTopWidth), "0px", "usage heading has a single section divider");
    const member = details.locator("details").filter({ hasText: "执行者" }).first();
    await member.locator("summary").first().click();
    const avatar = member.locator('[data-role="worker"]');
    await avatar.locator("svg").waitFor();
    const geometry = await avatar.evaluate(el => ({ w: el.offsetWidth, h: el.offsetHeight,
      radius: getComputedStyle(el).borderRadius, dot: getComputedStyle(el, "::after").width }));
    assert.equal(geometry.w, geometry.h);
    assert.notEqual(geometry.radius, "50%");
    assert.equal(geometry.dot, "8px");
    const model = member.getByRole("combobox", { name: "模型", exact: true });
    await model.selectOption({ label: "sample / available-model" });
    await member.getByRole("combobox", { name: "推理强度" }).selectOption("high");
    await snapshot("member-model");
    const saveModel = member.getByRole("button", { name: "保存模型" });
    await saveModel.click();
    await member.getByText("已保存，下一轮生效。").waitFor();
    assert.deepEqual(await page.evaluate(() => window.memberPolicy), { mode: "pinned", provider: "sample", modelId: "available-model", thinkingLevel: "high" });
    await model.selectOption({ label: "沿用成员会话模型" });
    await saveModel.click();
    await page.waitForFunction(() => window.memberPolicy?.mode === "session");
    await member.getByRole("button", { name: "压缩上下文" }).click();
    await member.getByRole("button", { name: "智能压缩" }).click();
    await member.getByText("模型无法处理这么长的上下文，请使用本地精简。").waitFor();
    await snapshot("member-recovery");
    await member.getByRole("button", { name: "本地精简" }).click();
    await member.getByText("上下文已精简，原消息已保留。可以继续对话。").waitFor();
    assert.equal(await page.evaluate(() => window.contextMode), "local");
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

    await t.test("settings reuse recent changes and preserve in-progress edits across sync and reconnects", async () => {
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.reload();
      await page.getByRole("button", { name: "群聊设置", exact: true }).click();
      const settings = page.getByRole("dialog", { name: "群聊设置" });
      const tab = name => settings.getByRole("button", { name, exact: true }).click();
      const changes = settings.getByText(/^修改说明 /);
      await settings.getByText("修改说明 6", { exact: true }).waitFor();
      const name = settings.getByLabel("群聊名称");
      await name.fill("还在输入的群名");
      await tab("工作区");
      const workspace = settings.getByLabel("工作区名称");
      await workspace.fill("共享工作区草稿");
      await tab("编排");
      const router = settings.getByRole("combobox", { name: /智能路由模型/ });
      await router.locator("option").filter({ hasText: "available-model" }).waitFor({ state: "attached" });
      await router.selectOption({ index: 1 });
      const concurrency = settings.getByLabel("最大并发");
      await concurrency.fill("3");
      await page.evaluate(() => {
        window.change(7);
        window.change(7);
        window.catchup([1,2,3,4,5,6]);
        window.catchup([7,8]);
      });
      await tab("概览");
      await settings.getByText("修改说明 8", { exact: true }).waitFor();
      assert.deepEqual(await changes.allTextContents(), [8,7,6,5,4,3].map(n => "修改说明 " + n));
      assert.equal(await name.inputValue(), "还在输入的群名");
      assert.equal(await settings.getByRole("alert").count(), 0);
      await page.evaluate(() => window.syncRoom({ name: "已保存的新群名" }));
      await page.waitForFunction(() => [...document.querySelectorAll("input")].some(el => el.value === "已保存的新群名"));
      assert.equal(await name.inputValue(), "已保存的新群名");
      await tab("工作区");
      assert.equal(await workspace.inputValue(), "共享工作区草稿");
      await tab("编排");
      assert.equal(await concurrency.inputValue(), "3");
      assert.match(await router.inputValue(), /available-model/);
      await tab("智能体");
      await settings.getByRole("button", { name: "显示高级设置" }).click();
      const binding = settings.getByLabel("绑定会话");
      assert.equal(await binding.inputValue(), "live");
      assert.equal(await binding.locator("option[value='other']").count(), 1);
      assert.deepEqual(await page.evaluate(() => window.missingSession), []);
      assert.deepEqual(errors, []);
    });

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
