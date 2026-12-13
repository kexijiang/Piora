import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareManualComposer } from "../manual-composer.mjs";
import { studioProvider } from "../studio-provider.mjs";
import { studioPage, narrowStudio } from "./studio.mjs";
import { studioProject } from "./studio-flow.mjs";

let provider,project,prepareProject;
const linked="原件库/寄送批次.txt";
const when="A-17/B 在周三上午九点送达。";
const where="地点在北岸图书馆。";
const note="未选内容 DO_NOT_SHARE_SCOPE\n"+when+"\n其他安排\n"+when;
const slip=where+"\nPRIVATE_NEIGHBOR 其他安排";
const question="校样送达北岸的时间和地点？";
const avoid=/DO_NOT_SHARE_SCOPE|PRIVATE_NEIGHBOR|未选内容|其他安排|私人便笺/;

export const studioExcerpts={
  id:"studio-excerpts",
  mode:"loopback-model",
  scope:"Electron, the local library and one scripted SDK response",
  coverage:["projects load after opening Studio","exact punctuation match","keyboard selection from repeated lines","reorder across searches",
    "verify payload and exact model scope","review and follow only supported references","prevent reuse after source change"],
  limits:["isolated profile","no cloud model","one simulated failed HTTP request before the model call"],
  async prepare(context) {
    // Start with no cached project in this profile. Reveal a fixture only
    // through the delayed, real sidebar and metadata requests below.
    context.env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
    provider=await studioProvider(context,context.directory);
    prepareProject=async()=>{
      ({project}=await studioProject(context));
      await mkdir(join(project,"原件库"));
      await writeFile(join(project,linked),note);
    };
  },
  async run(context) {
    const {step,waitUntil,page}=context;
    await prepareManualComposer(page);
    const metadata=url=>url.pathname==="/api/sessions" && ["metadata","sidebar"].includes(url.searchParams.get("view"));
    let release,held=false;
    const gate=new Promise(resolve=>{ release=resolve; });
    const pause=async route=>{
      held=true;
      await gate;
      await route.continue().catch(()=>{});
    };
    await page.route(metadata,pause);
    context.signal.addEventListener("abort",()=>release(),{once:true});
    await prepareProject();
    await context.reload();
    const board=await studioPage(context);
    const {dialog,button,section,action,fill,capture}=board;
    const scope=()=>dialog().getByRole("region",{name:"资料选段",exact:true});
    const scoped=name=>scope().getByRole("button",{name,exact:typeof name==="string"});
    const lookup=async text=>{
      await fill("输入关键词查找原文",text);
      return action("source.search",button("检索"));
    };
    const card=()=>dialog().getByRole("region",{name:"检索结果"}).locator('[data-excerpt="1"]');
    const mark=()=>dialog().locator("pre mark");
    const input=()=>dialog().getByRole("textbox",{name:"关于选段的问题"});
    const send=()=>scoped("发送 2 段并提问");
    const keep=async(end,expected)=>{
      await card().getByRole("button",{name:"截取文字"}).click();
      const box=card().getByRole("textbox",{name:"选中要摘录的文字"});
      await box.focus();
      const original=await box.inputValue();
      await box.press("Control+a");
      await box.press("x");
      await box.press("Delete");
      assert.equal(await box.inputValue(),original);
      await box.press(end ? "Control+End" : "Control+Home");
      await box.press(end ? "Shift+Home" : "Shift+End");
      const selected=await box.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd));
      assert.equal(selected,expected);
      await card().getByRole("button",{name:"加入所选文字"}).click();
      await box.waitFor({state:"hidden"});
    };
    const verify=()=>assert.deepEqual(provider.failures,[]);
    const preview=async()=>{
      await waitUntil(async()=>await scope().locator("pre").count()===2,"two visible outgoing excerpts");
      assert.deepEqual(await scope().locator("pre").allTextContents(),[where,when]);
      assert.doesNotMatch(await scope().innerText(),avoid);
      assert.ok((await scope().innerText()).includes(linked));
    };
    let first,second;
    await step("prepare-separate-local-sources",async()=>{
      await section("library");
      await button("添加资料").click();
      await button("项目文件").click();
      const projects=dialog().getByLabel(/^项目目录/);
      try {
        await waitUntil(()=>held,"held request for the project list");
        assert.equal(await projects.locator("option").filter({hasText:project}).count(),0);
        // A newly written JSONL may arrive during the server's catalog TTL.
        // Verify the fixture is discoverable before releasing the UI reads.
        let nextCheck=0;
        await waitUntil(()=>{
          if(Date.now()<nextCheck) return false;
          nextCheck=Date.now()+1200;
          return page.evaluate(async cwd=>{
            const response=await fetch("/api/sessions",{cache:"no-store"});
            return response.ok && (await response.json()).sessions.some(s=>s.cwd===cwd);
          },project);
        },"synthetic conversation discovered on disk");
        assert.equal(await projects.locator("option").filter({hasText:project}).count(),0);
      } finally {
        release();
        await page.unroute(metadata,pause);
      }
      await projects.selectOption({label:project});
      await fill("项目内的相对路径",linked);
      first=await action("source.file",button("保存资料"));
      assert.equal(first.project,project);
      assert.equal(first.path,linked);
      await dialog().getByRole("heading",{name:"寄送批次.txt",exact:true}).waitFor();
      for (const [name,body] of [["私人便笺","未选内容 DO_NOT_SHARE_SCOPE"],["交接单",slip]]) {
        await section("library");await button("添加资料").click();
        await fill("资料名称",name);
        await fill("正文",body);
        const saved=await action("source.note",button("保存资料"));
        if(name==="交接单") second=saved;
        await button("编辑资料").waitFor();
      }
      await section("library");
      assert.equal(provider.calls.length,0);
    });
    await step("literal-search-and-a-repeated-line",async()=>{
      await dialog().getByRole("checkbox",{name:"精确查找"}).check();
      const hits=await lookup("a-17/B");
      assert.deepEqual(hits.map(p=>p.sourceId),[first.id]);
      assert.equal(await card().locator("mark").textContent(),"A-17/B");
      await capture("02-search");
      await keep(true,when);
      await button("核对选段").waitFor();
      assert.ok(await card().getByRole("button",{name:"加入选段"}).isDisabled());
      await capture("03-overlap");
    });
    await step("preserve-and-review-selections-across-searches",async()=>{
      const hits=await lookup("北岸图书馆");
      assert.deepEqual(hits.map(p=>p.sourceId),[second.id]);
      await keep(false,where);
      await button("核对选段").click();
      await scoped(/上移选段 2/).click();
      await preview();
      await scoped("带着选段提问").click();
      assert.ok(await send().isDisabled());
      await input().fill(question);
      await scope().getByLabel(/^模型选择/).selectOption("economy");
      await capture("04-review");
      await narrowStudio(board,"05-narrow",360);
      await scoped("定位原文").last().click();
      await mark().waitFor();
      assert.equal(await mark().textContent(),when);
      assert.equal(await mark().evaluate(el=>el.previousSibling.textContent.length),note.lastIndexOf(when));
      await capture("06-original");
      await button("返回").click();
      await preview();
      assert.equal(await input().inputValue(),question);
      assert.equal(await scope().getByLabel(/^模型选择/).inputValue(),"economy");
      assert.equal(provider.calls.length,0);
    });
    await step("keep-edits-after-a-failed-request",async()=>{
      await page.route("**/api/studio",route=>{
        const request=route.request();
        if(request.method()==="POST" && request.postDataJSON().action==="source.excerpts")
          return route.fulfill({status:503,json:{error:"示例请求未送达"}});
        return route.continue();
      });
      try {
        await send().click();
        await scope().getByText("示例请求未送达",{exact:true}).waitFor();
        assert.equal(await input().inputValue(),question);
        await preview();
        assert.equal(provider.calls.length,0);
      } finally {await page.unroute("**/api/studio");}
    });
    await step("one-model-call-for-exactly-the-two-reviewed-excerpts",async()=>{
      const request=page.waitForRequest(r=>r.method()==="POST" && r.url().endsWith("/api/studio") && r.postDataJSON().action==="source.excerpts");
      const answer=await action("source.excerpts",send());
      const sent=(await request).postDataJSON();
      assert.equal(sent.acknowledge,true);
      assert.deepEqual(sent.sources,[second.id,first.id]);
      assert.deepEqual(sent.excerpts,[[second,0,where],[first,note.lastIndexOf(when),when]].map(([s,offset,text])=>({
        sourceId:s.id,digest:s.digest,title:s.title,offset,length:text.length,
      })));
      assert.doesNotMatch(JSON.stringify(sent),avoid);
      assert.doesNotMatch(JSON.stringify(sent),/原件库|海港资料|desktop-e2e-/);
      assert.deepEqual(answer.hits.map(p=>p.text),[where,when]);
      assert.equal(answer.usage.length,1);
      verify();
      assert.deepEqual(provider.calls.map(c=>[c.kind,c.model,c.tools]),[["excerpts","economy-test",0]]);
      await button("[2]").waitFor();
      await dialog().getByText(/没有对应原文的编号/).waitFor();
      assert.deepEqual(await dialog().locator("[data-model-answer] button").allTextContents(),["[2]","[1]"]);
      assert.match(await dialog().locator("[data-model-answer]").textContent(),/\[03\] \[0\] \[9\]/);
      assert.equal(await dialog().getByText("提炼关键词",{exact:true}).count(),0);
      await capture("07-answer");
      await button("[2]").click();
      await mark().waitFor();
      assert.equal(await mark().textContent(),when);
      await button("返回").click();
      await button("保存回答和原文").click();
      const draft=await dialog().getByLabel("正文").inputValue();
      assert.ok(draft.endsWith("[1] 交接单\n"+where+"\n\n[2] 寄送批次.txt\n"+when));
      assert.doesNotMatch(draft,avoid);
      await button("返回").click();
    });
    await step("change-a-source-and-reject-stale-selections",async()=>{
      await button("[1]").click();
      await mark().waitFor();
      assert.equal(await mark().textContent(),where);
      await button("编辑资料").click();
      await fill("资料名称","已经修改的交接单");
      await action("source.note",button("保存资料"));
      await dialog().getByRole("heading",{name:"已经修改的交接单",exact:true}).waitFor();
      await button("返回").click();
      await button("核对选段").click();
      await scope().getByText(/有选段的来源已经改变/).waitFor();
      assert.equal(await input().inputValue(),question);
      assert.ok(await send().isDisabled());
      assert.equal(await button("[1]").count(),0);
      await capture("08-stale");
      await scoped(/移除选段 1/).click();
      assert.ok(await scoped("发送 1 段并提问").isEnabled());
      await scoped("清空选段").click();
      await scoped("确认").click();
      await scope().waitFor({state:"hidden"});
      assert.equal(provider.calls.length,1);
      verify();
    });
  },
};
