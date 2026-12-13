import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage } from "./studio.mjs";
import { studioProvider } from "../studio-provider.mjs";

let id, cwd, settings, provider;
const command="node --test proof.test.mjs\nnode consent-marker.mjs";
const marker=() => join(cwd,"ran.txt");
const assertUnchanged=async()=>{
  await assert.rejects(readFile(marker()),{code:"ENOENT"});
  for (const name of ["default",id]) {
    const value=JSON.parse(await readFile(join(settings,name+".json"),"utf8"));
    assert.equal(value.mode,"ask",name+" still asks before executing");
  }
  assert.deepEqual(provider.failures,[]);
};

export const studioConsent={
  id:"studio-consent",
  mode:"loopback-model",
  scope:"Real chat and tool approval bridge in an isolated profile, local model",
  coverage:["inspect full commands and file contents","cancel a full access change","Escape under Studio",
    "ordinary chat in the review queue","decline and keep permission mode","no marker written"],
  limits:["scripted tool request, ordinary chat and viewport emulation","no external model or user data"],
  async prepare(context) {
    context.env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
    const dir=join(context.paths.agent,"sessions","--approval-fixture--");
    cwd=join(context.directory,"海港资料");
    await mkdir(dir,{recursive:true});
    await mkdir(cwd);
    provider=await studioProvider(context,cwd);
    await writeFile(join(cwd,"guide.md"),"初版 · 需要改动");
    await writeFile(join(cwd,"consent-marker.mjs"),
      "import {writeFileSync} from 'node:fs';\nwriteFileSync('ran.txt','ok');\nconsole.log('MARKER_WRITTEN');\n");
    id=randomUUID();
    const timestamp=new Date().toISOString();
    const entries=[
      {type:"session",version:3,id,cwd,timestamp},
      {type:"model_change",id:"20000000",parentId:null,timestamp,provider:"studio-local-fixture",modelId:"default-test"},
      {type:"message",id:"20000001",parentId:"20000000",timestamp,message:{role:"user",content:"准备核对两个测试文件。",timestamp:Date.now()}},
      {type:"message",id:"20000002",parentId:"20000001",timestamp,message:{role:"assistant",content:[{type:"text",text:"我会等你确认再执行。"}],
        provider:"studio-local-fixture",model:"default-test",api:"openai-completions",stopReason:"stop",timestamp:Date.now(),
        usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}},
      {type:"session_info",id:"20000003",parentId:"20000002",timestamp,name:"核对样例脚本"},
    ];
    await writeFile(join(dir,timestamp.replaceAll(":","-")+"_"+id+".jsonl"),entries.map(x=>JSON.stringify(x)).join("\n")+"\n");
    settings=join(context.paths.agent,"piora","tool-permissions");
    await writeFile(join(settings,id+".json"),JSON.stringify({schemaVersion:2,mode:"ask",revision:1}));
  },
  async run(context) {
    const {page,step,waitUntil}=context;
    const board=await studioPage(context);
    const {open,dialog,capture,button}=board;
    const surface=page.locator('[data-chat-surface][data-session-id="'+id+'"]');
    const prompt=surface.locator("[data-tool-approval]");
    const commandBox=prompt.locator("[data-approval-command]");
    const chat='[data-studio-chat="'+id+'"]';
    const press=name=>prompt.getByRole("button",{name,exact:true}).click();
    const screenshot=name=>page.screenshot({path:join(context.directory,name+".png"),animations:"disabled"});
    const pending=async()=>{
      await prompt.waitFor();
      assert.equal(provider.calls.filter(c=>c.kind==="pending-review").length,1);
      assert.equal(provider.calls.filter(c=>c.kind==="declined").length,0);
      await assertUnchanged();
    };
    await step("ordinary-chat-shows-every-command",async()=>{
      await dialog().locator("[data-studio-close]").click();
      const row=page.locator('[data-session-drag-id="'+id+'"]');
      const show=page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first();
      if (!await row.isVisible() && await show.isVisible()) await show.click();
      await row.click();
      await surface.locator("textarea").first().fill("请在样例项目里核对这两个文件，等我审批。STUDIO_DECLINE");
      await surface.getByRole("button",{name:/^(发送|Send)$/}).click();
      await pending();
      assert.equal(await commandBox.textContent(),command);
      assert.equal(await prompt.locator("[data-approval-cwd]").textContent(),cwd);
      assert.equal(await prompt.locator("details").count(),3);
      await screenshot("02-command");
      const detail=prompt.locator("details").filter({hasText:"consent-marker.mjs"}).filter({has:page.getByText("查看文件内容")});
      await detail.locator("summary").click();
      await detail.locator("pre").filter({hasText:"MARKER_WRITTEN"}).waitFor();
      await screenshot("03-script");
      await detail.locator("summary").click();
      await prompt.getByText("完整请求和核对依据",{exact:true}).click();
      const raw=prompt.locator("[data-approval-raw]");
      await raw.waitFor();
      const text=await raw.textContent();
      assert.equal(JSON.parse(text.slice(text.indexOf("\n\n")+2)).args.command,command);
      await prompt.getByText("完整请求和核对依据",{exact:true}).click();
    });
    await step("changing-default-is-a-separate-choice",async()=>{
      await press("完全访问…");
      await prompt.getByText(/其他工具都将获准/).waitFor();
      await pending();
      await screenshot("04-confirm-default");
      await page.keyboard.press("Escape");
      await prompt.getByRole("button",{name:"允许本次"}).waitFor();
      await pending();
      const cdp=await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width:390,height:780,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        const fits=el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1 && el.getBoundingClientRect().left>=-1;
        assert.ok(await prompt.evaluate(fits));
        assert.ok(await commandBox.evaluate(fits));
        assert.ok(await prompt.getByRole("button",{name:"拒绝"}).evaluate(fits));
        await screenshot("05-narrow");
      } finally { await cdp.send("Emulation.clearDeviceMetricsOverride");await cdp.detach(); }
      await pending();
    });
    await step("escape-in-studio-does-not-answer-hidden-request",async()=>{
      // Crossing the small-screen breakpoint can collapse the sidebar.
      // The closed panel stays mounted and inert. Reopen it through its
      // visible toolbar control before using Studio's ordinary entry point.
      if (await page.locator("[data-studio-open]").evaluate(el=>!!el.closest("[inert]"))) {
        await page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first().click();
      }
      await open();
      await dialog().locator(chat).getByText("等你审批").waitFor();
      await button("集中处理").click();
      const inbox=dialog().locator("[data-studio-inbox]");
      await inbox.locator(chat).waitFor();
      assert.equal(await inbox.locator("[data-studio-chat]").count(),1);
      assert.equal(await inbox.getByRole("button",{name:"允许本次"}).count(),0);
      await capture("06-inbox");
      await page.keyboard.press("Escape");
      await dialog().locator("[data-home-attention]").waitFor();
      await pending();
      await button("集中处理").click();
      await inbox.locator(chat).click();
      await dialog().waitFor({state:"hidden"});
      await pending();
    });
    await step("reject-and-return-to-empty-queue",async()=>{
      await press("拒绝");
      await prompt.waitFor({state:"hidden"});
      await waitUntil(()=>provider.calls.some(c=>c.kind==="declined"),"SDK observed rejection");
      await surface.getByText("已取消操作，未执行测试。",{exact:true}).waitFor();
      await assertUnchanged();
      await page.locator("[data-studio-resume]").click();
      await dialog().locator("[data-studio-inbox]").waitFor();
      await dialog().getByText("现在没有待处理事项",{exact:true}).waitFor();
      assert.equal(await dialog().locator("[data-studio-chat]").count(),0);
      await capture("07-empty");
      await assertUnchanged();
    });
  },
};
