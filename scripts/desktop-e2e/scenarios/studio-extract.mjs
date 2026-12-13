import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";
import { captureTurn, studioProject } from "./studio-flow.mjs";
import { studioProvider } from "../studio-provider.mjs";

let project,provider;
const intro="校样会的安排";
const first="2027-03-06 核对引文，待办";
const second="排版样章到三月九日，进行中";
const source=[intro,first+"。",second+"。","讨论封面颜色，尚未定日期。"].join("\n\n");

export const studioExtract={
  id:"studio-extract",
  mode:"loopback-model",
  scope:"Real Electron and a local tool-free model with controlled records and errors",
  coverage:["split local notes","exclude exact duplicates","review snippets from a chat","choose a model",
    "drop a fabricated quote","correct typed data","verify costs and undo the accepted rows",
    "select part of a note and cancel the in-flight model request"],
  limits:["synthetic chat and loopback replies","no third-party model quality, costs or real user data"],
  async prepare(ctx) {
    project=await studioProject(ctx,{question:"PRIVATE_QUESTION",reply:source+"\n\nPRIVATE_REMAINDER"});
    provider=await studioProvider(ctx,project.project);
  },
  async run(context) {
    const {page,step}=context;
    const board=await studioPage(context);
    const {dialog,button,fill,section,action,api,capture,make}=board;
    const destination=()=>dialog().getByRole("combobox",{name:"添加到",exact:true});
    const field=name=>dialog().getByLabel(name,{exact:true});
    const current=n=>dialog().locator('[data-review-current="'+n+'"]');
    const cell=name=>dialog().getByRole("cell",{name,exact:true});
    const entries=app=>api("?view=entries&id="+app.id);
    const calls=()=>provider.calls.filter(item=>item.kind==="extract-rows");
    let notes,tasks;
    await step("local-lines-in-a-private-app",async()=>{
      await fill("应用名和列名","读书笔记：笔记、出处");
      await button("预览表单").click();
      notes=await action("app.save",dialog().locator("[data-save-app]"));
      await button("记录").click();
      await button("导入记录").click();
      await button("整理成记录").click();
      assert.equal(await destination().inputValue(),notes.id);
      assert.ok(await destination().isDisabled());
      const note="PRIVATE_NOTE";
      await fill("原文","清点参考书\n\n"+note+"\n清点参考书");
      await button("预览记录").click();
      await current(1).waitFor();
      assert.equal(await field("笔记").inputValue(),"清点参考书");
      await dialog().locator('[data-review-index="2"]').click();
      await fill("出处","目录");
      await button("采用并看下一条").click();
      await current(3).waitFor();
      const check=await action("entry.preview",button("核对数据"));
      assert.deepEqual([check.count,check.duplicates,check.invalid],[2,1,0]);
      assert.equal((await entries(notes)).count,0);
      await action("entry.import",button("确认导入 2 条"));
      await cell("目录").waitFor();
      const data=await entries(notes);
      assert.equal(data.rows.find(row=>row.values.笔记===note).values.出处,"目录");
      assert.ok(data.rows.every(row=>row.note===""));
      assert.equal(calls().length,0);
    });
    await step("sending-is-explicit-and-scoped",async()=>{
      await section("today");
      await button("新建应用").click();
      tasks=await make("calendar");
      await captureTurn(board,project,intro);
      await button("整理成记录").click();
      assert.equal(await field("原文").inputValue(),project.reply);
      await fill("原文",source);
      await destination().selectOption(tasks.id);
      await button("AI 提取").click();
      await field("本次提取模型").selectOption("studio-local-fixture/economy-test");
      await dialog().getByText("核对将发送的列和选项",{exact:true}).click();
      await dialog().getByText(/进度 · 待办/).waitFor();
      assert.equal(calls().length,0);
      await capture("02-send");
      const proposal=await action("entry.extract",button("发送并提取"));
      assert.deepEqual([proposal.items.length,proposal.discarded,proposal.usage.tokens],[3,1,150]);
      assert.equal(calls().length,1);assert.equal(calls()[0].tools,0);
      assert.deepEqual(provider.failures,[]);
      await current(1).waitFor();
      await dialog().getByText(/1 条建议找不到原文/).waitFor();
      assert.equal(await field("事项").inputValue(),"核对引文");
      assert.equal(await button("核对数据").isDisabled(),true);
      assert.doesNotMatch(await dialog().innerText(),/不应出现|PRIVATE_|虚构的新任务/);
      assert.equal((await entries(tasks)).count,0);
      await capture("03-evidence");
    });
    await step("correct-dates-and-accept-individually",async()=>{
      await button("采用并看下一条").click();
      await current(2).waitFor();
      await current(2).getByText(/2027-02-30/).waitFor();
      assert.equal(await field("截止日期").inputValue(),"");
      assert.ok(await button("采用并看下一条").isDisabled());
      await capture("04-invalid");
      const viewport=await page.context().newCDPSession(page);
      try {
        await viewport.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        await field("截止日期").focus();
        await capture("04b-narrow");
        await fill("截止日期","2027-03-09");
        assert.ok(await button("采用并看下一条").isEnabled());
      } finally { await viewport.send("Emulation.clearDeviceMetricsOverride");await viewport.detach(); }
      await current(2).getByText(/这些值和原文写法不同/).waitFor();
      await button("采用并看下一条").click();
      await current(3).waitFor();
      await current(3).getByText(/这些值和原文写法不同/).waitFor();
      assert.equal(await field("进度").inputValue(),"已完成");
      await button("跳过").click();
      await dialog().getByRole("checkbox",{name:/保存到记录备注/}).check();
      const check=await action("entry.preview",button("核对数据"));
      assert.equal(check.count,2);assert.equal(check.invalid,0);
      assert.deepEqual(check.sample.map(r=>r.note),[first,second]);
      assert.equal((await entries(tasks)).count,0);
      await capture("05-selected");
      await dialog().locator('[data-review-index="1"]').click();
      await fill("备注","人工核对");
      assert.equal(await button(/确认导入/).count(),0);
      await dialog().getByText("已采用 1 / 3",{exact:true}).waitFor();
      await button("采用并看下一条").click();
      await action("entry.preview",button("核对数据"));
      await action("entry.import",button("确认导入 2 条"));
      await cell("人工核对").waitFor();
      await cell("2027-03-09").waitFor();
      const data=await entries(tasks);
      assert.equal(data.count,2);
      assert.deepEqual(data.rows.map(r=>r.note),[first,second]);
      assert.doesNotMatch(JSON.stringify(data),/封面颜色|PRIVATE_|2027-02-30|2027-04-20|不应出现/);
      assert.equal((await api()).runs.length,0);
      await capture("06-saved");
    });
    await step("usage-is-attributed-and-undo-does-not-reissue-the-model",async()=>{
      const usage=await api("?view=usage&id="+tasks.id);
      assert.equal(usage.totals.tokens,150);
      assert.equal(usage.latest[0].kind,"extract");
      assert.equal(usage.latest[0].appId,tasks.id);
      assert.doesNotMatch(JSON.stringify(usage),/引文|校样会|PRIVATE_|排版/);
      assert.equal((await api("?view=usage&id="+notes.id)).totals.tokens,0);
      await button("撤销导入").click();
      await action("entry.undo",button("确认"));
      assert.equal((await entries(tasks)).count,0);
      assert.equal((await entries(notes)).count,2);
      assert.equal(calls().length,1);
      assert.deepEqual(provider.failures,[]);
    });
    await step("send-only-a-library-selection-and-cancel",async()=>{
      await section("library");
      await button("添加资料").click();
      await fill("资料名称","评审记录");
      const sectionText="待确认的校样时间";
      await fill("正文","无关章节。"+sectionText+"。后续留在本地。");
      await action("source.note",button("保存资料"));
      const source=dialog().locator("pre").filter({hasText:"无关章节"});
      await source.waitFor();
      const {from,to,y}=await source.evaluate((element,match)=>{
        const range=document.createRange();
        const offset=element.textContent.indexOf(match);
        range.setStart(element.firstChild,offset);
        range.setEnd(element.firstChild,offset+match.length);
        const box=range.getBoundingClientRect();
        return {from:box.left+1,to:box.right-1,y:box.y+box.height/2};
      },sectionText);
      await page.mouse.move(from,y);
      await page.mouse.down();
      await page.mouse.move(to,y,{steps:16});
      await page.mouse.up();
      await button("整理所选文字").waitFor();
      await capture("07-selection");
      await button("整理所选文字").click();
      assert.equal(await field("原文").inputValue(),sectionText);
      await destination().selectOption(tasks.id);
      await button("AI 提取").click();
      await field("本次提取模型").selectOption("studio-local-fixture/economy-test");
      await button("发送并提取").click();
      await context.waitUntil(()=>provider.holds.length===1,"model request open");
      assert.equal(await field("原文").isEditable(),false);
      await button("停止提取").click();
      await context.waitUntil(()=>provider.holds[0].closed,"real model request closed");
      assert.ok(await field("原文").isEditable());
      assert.equal(await field("原文").inputValue(),sectionText);
      assert.equal((await entries(tasks)).count,0);
      assert.equal(calls().length,2);
      assert.deepEqual(provider.failures,[]);
    });
  },
};
