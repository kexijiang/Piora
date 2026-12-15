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

async function checkSettingsNavigation(page) {
  const settings = page.getByRole("dialog", { name: "群聊设置" });
  const nav = settings.getByRole("navigation", { name: "群聊设置分类" });
  const remove = settings.getByRole("button", { name: "删除群聊", exact: true });
  const confirm = page.getByRole("dialog", { name: "删除群聊" });
  const viewport = page.viewportSize();
  for (const size of [viewport, { width: 320, height: 640 }]) {
    await page.setViewportSize(size);
    assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    for (const name of ["概览", "工作区", "编排", "智能体"]) {
      const tab = nav.getByRole("button", { name, exact: true });
      await tab.click();
      assert.equal(await tab.getAttribute("aria-current"), "page");
      assert.equal(await nav.locator("[aria-current=page]").count(), 1);
      if (name === "工作区") {
        const custom = settings.getByRole("button", { name: "项目内目录" });
        await custom.click();
        assert.equal(await custom.getAttribute("aria-pressed"), "true");
        await settings.getByRole("button", { name: /托管/ }).click();
        assert.equal(await custom.getAttribute("aria-pressed"), "false");
      }
      // Check the hit target before Playwright has a chance to auto-scroll it into view.
      assert.ok(await remove.evaluate(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), `Delete group should be directly accessible from ${name} at ${size.width}px`);
    }
    await remove.click();
    await confirm.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === "取消");
    await page.keyboard.press("Enter");
    await confirm.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.deleteRequested), undefined);
    await settings.waitFor();
  }
  await page.setViewportSize(viewport);
}

test("group creation and member settings use custom identities without required workflow roles", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-room-members-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=function(s){const prefix=require("node:path").basename(this.resourcePath).split(".")[0]+"_";return "export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+m[1]])))}`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useState} from "react";
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {ConfirmationHost} from "@/components/ConfirmDialog";
import {RoomSidebarSection} from "@/components/RoomSidebarSection";
import {RoomSettingsDialog} from "@/components/RoomSettingsDialog";
import {createRoomChatProfile} from "@/lib/team-agent-templates";
const member={memberId:"member",profile:createRoomChatProfile({name:"小林",role:"coordinator"}),binding:{sessionId:"hidden",cwd:"F:/fixture",managedByPiora:true,status:"ready"}};
let room={id:"room",name:"写作群",projectRoot:"F:/fixture",workspace:{mode:"managed",path:"F:/fixture/shared",label:"共享"},coordination:{mode:"manual",coordinatorMemberId:"member",maxConcurrency:1,leaseDurationMs:60000},members:[member]};
window.requests=[];
window.fetch=async(url,options={})=>{
  if(options.method === "DELETE") window.deleteRequested=true;
  const body=options.body ? JSON.parse(options.body) : null;
  if(url==="/api/identities") return Response.json({identities:[]});
  if(body) window.requests.push({url,body});
  if(options.method === "PATCH") {
    if(window.failSave) return new Response(JSON.stringify({error:{message:"保存失败，请重试"}}),{status:500});
    if(body.expectedRevision !== room.members[0].profile.revision) return new Response(JSON.stringify({error:{message:"配置已变化，请取消编辑后重试"}}),{status:409});
    room={...room,members:room.members.map(m=>({...m,profile:{...m.profile,...body.patch,revision:m.profile.revision+1}}))};
    return new Response(JSON.stringify({room}));
  }
  return new Response(JSON.stringify(options.method==="POST"?{room}:url==="/api/sessions"?{sessions:[]}:{rooms:[],audit:[]}),{headers:{"Content-Type":"application/json"}});
};
function App(){const[settings,setSettings]=useState(false);const[current,setCurrent]=useState(room);window.refreshRoom=(rename)=>{room={...room,members:room.members.map(m=>({...m,profile:{...m.profile,...(rename?{name:rename,revision:m.profile.revision+1}:{})}}))};setCurrent(room)};return <I18nProvider><ConfirmationHost/>{settings?<RoomSettingsDialog initialSection="agents" room={current} onClose={()=>setSettings(false)} onRoomChange={setCurrent} onRoomDeleted={()=>{}}/>:<RoomSidebarSection sessions={[{id:'source',name:'编辑会议',cwd:'F:/fixture'}]} selectedSessionId={null} selectedRoomId={null} activeProjectRoot="F:/fixture" onSelectRoom={()=>setSettings(true)}/>}</I18nProvider>}
createRoot(document.getElementById("root")).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false,
      entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const sheet = async file => {
      const prefix = path.basename(file) + "_";
      return (await readFile(path.join(repo, "components/" + file + ".module.css"), "utf8"))
        .replace(/\.([a-zA-Z][\w-]*)/g, "." + prefix + "$1").replace(/:global\(([^)]+)\)/gu, "$1");
    };
    const css = await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8")
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + await sheet("RoomSidebarSection") + await sheet("RoomSettingsDialog") + await sheet("ConfirmDialog")
      + await sheet("identities/IdentityPanel") + await sheet("RoomWorkspace");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.route("https://room-members.test/**", async route => {
      if (new URL(route.request().url()).pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, "bundle.js")) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><meta charset="utf-8"><style>${css}</style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    await page.goto("https://room-members.test/");
    await page.getByRole("button", { name: "群聊", exact: true }).hover();
    await page.getByRole("button", { name: "新建群聊", exact: true }).click();
    const snapshot = async name => {
      if (process.env.PIORA_ROOM_SNAPSHOTS) await page.getByRole("dialog").screenshot({ path: path.join(process.env.PIORA_ROOM_SNAPSHOTS, name + ".png") });
    };
    const pick = page.getByRole("button", { name: /^阿码/ });
    await pick.click();
    assert.equal(await pick.getAttribute("aria-pressed"), "true");
    await snapshot("choose");
    await page.getByRole("searchbox").fill("x-not-present");
    await page.getByRole("button", { name: "取消选择 阿码" }).click();
    await page.getByRole("searchbox").fill("");
    assert.equal(await pick.getAttribute("aria-pressed"), "false");
    await page.getByRole("button", { name: "高级建群", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: /自由群聊/ }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByRole("combobox").count(), 0);
    await page.getByRole("button", { name: /任务编排（高级）/ }).click();
    assert.equal(await page.getByRole("checkbox", { name: "可复用已有会话" }).count(), 0);
    await snapshot("advanced-project");
    await page.getByRole("button", { name: /自由群聊/ }).click();
    await page.getByRole("textbox", { name: "成员名称 1", exact: true }).fill("小林");
    await page.getByRole("textbox", { name: "成员设定（可选） 1", exact: true }).fill("善于追问的写作搭档");
    const advanced = page.getByRole("dialog", { name: "高级建群" });
    const createGroup = advanced.getByRole("button", { name: "创建群聊", exact: true });
    const reuse = advanced.getByRole("checkbox", { name: "可复用已有会话" });
    const firstMember = advanced.getByRole("textbox", { name: "成员名称 1", exact: true });
    const groupName = advanced.getByRole("textbox", { name: "群名称" });
    assert.ok((await groupName.boundingBox()).x < (await firstMember.boundingBox()).x, "desktop uses adjacent groups");
    await reuse.check();
    assert.equal(await firstMember.count(), 0, "do not offer edits to names discarded when sessions are reused");
    assert.equal(await createGroup.isEnabled(), false);
    await advanced.getByRole("checkbox", { name: /编辑会议/ }).check();
    assert.equal(await createGroup.isEnabled(), true);
    await reuse.uncheck();
    assert.equal(await firstMember.inputValue(), "小林");
    await snapshot("advanced");
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await snapshot("advanced-dark");
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 390, height: 844 });
    const noHorizontalOverflow = async () => assert.ok(await page.getByRole("dialog").evaluate(dialog =>
      [dialog, ...dialog.querySelectorAll('[class$="_content"],[class$="_dialogBody"]')].every(el => el.scrollWidth <= el.clientWidth + 1)));
    await noHorizontalOverflow();
    await snapshot("advanced-mobile");
    await page.setViewportSize({ width: 320, height: 640 });
    await noHorizontalOverflow();
    assert.ok((await groupName.boundingBox()).y < (await firstMember.boundingBox()).y, "narrow layout stacks the form above the roster");
    await firstMember.scrollIntoViewIfNeeded();
    assert.ok(await createGroup.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), "submit stays visible while working in the narrow roster");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "创建群聊", exact: true }).click();
    await page.getByRole("heading", { name: "群聊设置" }).waitFor();
    const created = await page.evaluate(() => window.requests[0].body);
    assert.equal(created.template, "custom");
    assert.equal(created.agents[0].roleDescription, "善于追问的写作搭档");
    assert.equal(created.agents[0].role, undefined);
    await checkSettingsNavigation(page);
    const assertRoleIcon = async () => {
      const avatar = page.locator('[data-role="coordinator"]').first();
      await avatar.locator("svg").waitFor();
      const contrast = await avatar.evaluate(el => {
        const style = getComputedStyle(el);
        const ctx = document.createElement("canvas").getContext("2d");
        const luminance = color => {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(c => c / 255);
          const [r, g, b] = rgb.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const values = [luminance(style.backgroundColor), luminance(style.color)];
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      });
      assert.ok(contrast >= 3, "Member role icon contrast " + contrast);
    };
    await assertRoleIcon();
    await snapshot("settings");
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
    await assertRoleIcon();
    await snapshot("settings-dark");
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    // Hidden managed sessions must still have a valid selection in advanced settings.
    await page.getByRole("button", { name: "显示高级设置" }).click();
    assert.equal(await page.getByLabel("绑定会话", { exact: true }).inputValue(), "hidden");
    await page.getByRole("button", { name: "收起高级设置" }).click();
    const memberName = page.getByLabel("显示名称", { exact: true }).first();
    await memberName.fill("编辑中的名字");
    for (let i = 0; i < 3; i++) await page.evaluate(() => window.refreshRoom());
    assert.equal(await memberName.inputValue(), "编辑中的名字");
    await page.evaluate(() => { window.failSave = true; });
    await page.getByRole("button", { name: "保存智能体", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "保存失败" }).waitFor();
    assert.equal(await memberName.inputValue(), "编辑中的名字");
    await page.evaluate(() => { window.failSave = false; window.refreshRoom("外部的新名字"); });
    assert.equal(await memberName.inputValue(), "编辑中的名字");
    await page.getByRole("button", { name: "保存智能体", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "配置已变化" }).waitFor();
    assert.equal(await memberName.inputValue(), "编辑中的名字");
    await page.getByRole("button", { name: "取消编辑", exact: true }).click();
    assert.equal(await memberName.inputValue(), "外部的新名字");
    await memberName.fill("成功保存的名字");
    const beforeSave = await page.evaluate(() => window.requests.length);
    await page.getByRole("button", { name: "保存智能体", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "完整配置已保存" }).waitFor();
    assert.equal((await page.evaluate(() => window.requests.slice(-1)))[0].body.patch.name, "成功保存的名字");
    assert.equal(await page.evaluate(() => window.requests.length), beforeSave + 1);
    await page.evaluate(() => window.refreshRoom());
    assert.equal(await memberName.inputValue(), "成功保存的名字");
    await page.getByLabel("显示名称", { exact: true }).last().fill("小周");
    await page.locator(".RoomSettingsDialog_addAgent textarea").fill("提供不同观点");
    await page.getByRole("button", { name: "添加成员", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "成员已加入" }).waitFor();
    const added = await page.evaluate(() => window.requests.at(-1).body);
    assert.equal(added.role, "participant");
    assert.equal(added.roleDescription, "提供不同观点");
    await page.setViewportSize({ width: 390, height: 844 });
    await noHorizontalOverflow();
    await snapshot("settings-mobile");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-room-members-"));
    await rm(directory, { recursive: true, force: true });
  }
});
