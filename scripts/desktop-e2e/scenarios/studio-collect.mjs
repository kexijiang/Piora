import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";
import { captureTurn, studioProject } from "./studio-flow.mjs";

let fixture;
const today=()=>{
  const now=new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
};
const intro="本周要校的文稿和会后的安排如下。";
const markdown=()=>[
  intro,"","## 稿件进度","| 编号 | 文稿 | 进度 | 页数 |","| --- | --- | --- | --- |",
  "| 0017 | **纸船** | 进行中 | 32 |","| 0018 | 波光 | 待办 | 19 |","| 0019 | 松涛 | 已完成 | 14 |",
  "","## 行动清单","| 事项 | 截止日期 | 进度 | 备注 |","| --- | --- | --- | --- |",
  "| 核对序章 | "+today()+" | 进行中 | 时间线\\|船期 |",
  "| 仅记录讨论，不设任务 | "+today()+" | 待办 | 待定 |",
  "| 把校样发给编辑 | 待确认 | 待办 | 打印两份 |",
].join("\n");

export const studioCollect={
  id:"studio-collect",
  scope:"Real Electron app, synthetic local chat, declarative report and temporary client-only dropped receipt.",
  coverage:["multiple Markdown tables","exclude and edit individual rows","create a data app","append with lineage",
    "invalid date and correction","replay-safe batch","calendar, trace and undo","paste quoted spreadsheet cells","narrow viewport"],
  limits:["synthetic text","no model, device, OS clipboard or release package"],
  async prepare(ctx) {
    fixture=await studioProject(ctx,{question:"整理本周校样和后续事项",reply:markdown()});
  },
  async run(context) {
    const {step,page}=context;
    const board=await studioPage(context);
    const {dialog,section,action,fill,button,api,capture,make}=board;
    const field=label=>dialog().getByLabel(label,{exact:true});
    const entries=app=>api("?view=entries&id="+app.id);
    const pick=()=>dialog().locator("[data-use-tables]");
    const select=label=>dialog().getByRole("checkbox",{name:label,exact:true});
    const cells=value=>dialog().getByRole("cell",{name:value,exact:true});
    const choose=()=>field("选择表格");
    let titles,tasks,report;
    await step("extract-chat-table-without-hidden-steps",async()=>{
      await captureTurn(board,fixture,intro);
      assert.equal(await pick().innerText(),"提取表格 · 2");
      await pick().click();
      await cells("0017").waitFor();
      assert.doesNotMatch(await dialog().innerText(),/PRIVATE_METADATA|打印两份/);
      await select("选择第 2 行").uncheck();
      await choose().selectOption("1");
      await cells("时间线|船期").waitFor();
      await choose().selectOption("0");
      assert.ok(!await select("选择第 2 行").isChecked());
      await capture("02-chat");
      await button("设置新应用字段").click();
      assert.equal(await dialog().getByRole("textbox",{name:"应用名称"}).inputValue(),"稿件进度");
      assert.equal(await field("列类型 1").inputValue(),"text");
      assert.equal(await field("列类型 3").inputValue(),"choice");
      const p=await action("table.preview",button("核对数据"));
      assert.equal(p.count,2);
      assert.equal((await api()).apps.length,0);
      titles=await action("table.create",button("创建并导入 2 条"));
      await cells("纸船").waitFor();
      const data=await entries(titles);
      assert.deepEqual(data.rows.map(row=>row.values.编号),["0017","0019"]);
      assert.ok(data.rows.every(row=>!row.runId && !row.fromTable));
      assert.equal(data.totals[0].sum,46);
      assert.doesNotMatch(JSON.stringify(data),/PRIVATE_METADATA|波光/);
      await button("看板").click();
      await dialog().locator("[data-entry-card]").first().waitFor();
      await capture("03-created");
    });
    await step("run-local-report-and-select-a-different-table",async()=>{
      await section("apps");
      await button("新建应用").click();
      tasks=await make("calendar");
      await section("apps");
      const spec={title:"编务会议",icon:"list",fields:[{name:"会议整理",kind:"multiline",required:true}],
        steps:[{kind:"report",title:"输出行动清单",text:"{{会议整理}}"}]};
      await dialog().locator('input[type="file"]').setInputFiles({
        name:"agenda.piora.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify({format:"piora.app",version:1,spec})),
      });
      await action("app.save",dialog().locator("[data-save-app]"));
      await fill("会议整理",fixture.reply);
      report=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      assert.equal(await dialog().locator("[data-report-layout] table").count(),2);
      await capture("04-report");
      await pick().click();
      await choose().selectOption("1");
      await select("选择第 2 行").uncheck();
      await field("导入到").selectOption(tasks.id);
      await button("对应到已有字段").click();
      const invalid=await action("entry.preview",button("核对数据"));
      assert.equal(invalid.invalid,1);
      assert.match(invalid.errors[0].message,/日期/);
      await dialog().getByText(/数据行 3 · 截止日期 · 日期无效/).waitFor();
      await capture("04b-invalid");
      assert.equal((await entries(tasks)).count,0);
      await button("返回").click();
      assert.equal(await choose().inputValue(),"1");
      assert.equal(await field("导入到").inputValue(),tasks.id);
      assert.equal(await select("选择第 2 行").isChecked(),false);
    });
    await step("edit-only-the-target-value-and-review-at-390px",async()=>{
      await button("编辑第 3 行").click();
      await fill("2 · 截止日期",today());
      await capture("05-edit");
      await button("应用修改").click();
      await dialog().getByText("已改",{exact:true}).waitFor();
      assert.match(await dialog().innerText(),/时间线\|船期/);
      await capture("06-selection");
      const viewport=await page.context().newCDPSession(page);
      try {
        await viewport.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        const nav=dialog().getByRole("navigation");
        assert.equal(await nav.evaluate(node=>node.scrollWidth-node.clientWidth),0);
        const phone=nav.locator('[data-studio-section="phone"]');
        assert.ok(await phone.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
        await capture("07-narrow");
        await button("对应到已有字段").click();
        const plan=await action("entry.preview",button("核对数据"));
        assert.equal(plan.invalid,0);
        assert.equal(plan.count,2);
        const preview=dialog().getByRole("region",{name:"导入预览"});
        await preview.waitFor();
        assert.ok(await preview.evaluate(el=>[...el.querySelectorAll("td,th")].every(cell=>getComputedStyle(cell).position!=="sticky")));
        await capture("08-narrow-preview");
      } finally {
        await viewport.send("Emulation.clearDeviceMetricsOverride");
        await viewport.detach();
      }
    });
    await step("lost-import-reply-recovery-preserves-source-order",async()=>{
      await page.evaluate(()=>{
        const original=window.fetch;
        window.fetch=async function(input,options) {
          const selected=input==="/api/studio" && options?.method==="POST" &&
            typeof options.body==="string" && JSON.parse(options.body).action==="entry.import";
          if (selected) window.fetch=original;
          const response=await original.call(window,input,options);
          if (selected && response.ok) {
            await response.arrayBuffer();
            throw new TypeError("Simulated lost import reply");
          }
          return response;
        };
      });
      await button("确认导入 2 条").click();
      await dialog().getByText("Simulated lost import reply",{exact:true}).waitFor();
      assert.equal((await entries(tasks)).count,2);
      const retry=await action("entry.import",button("确认导入 2 条"));
      assert.equal(retry.recovered,true);
      await cells("把校样发给编辑").waitFor();
      const data=await entries(tasks);
      assert.equal(data.count,2);
      assert.deepEqual(data.rows.map(row=>row.values.事项),["核对序章","把校样发给编辑"]);
      assert.deepEqual(data.rows.map(row=>row.fromTable),[
        {runId:report.id,table:2,row:1},{runId:report.id,table:2,row:3,edited:true},
      ]);
      assert.equal((await api()).runs.length,1);
      await button("日历").click();
      await dialog().locator("[data-calendar-entry]").filter({hasText:"把校样发给编辑"}).waitFor();
      await capture("09-calendar");
    });
    await step("trace-a-row-back-to-the-original-result",async()=>{
      await button("表格").click();
      await button("查看原表 2 · 数据行 3 · 已编辑").click();
      const original=dialog().locator('[data-report-layout] tr[aria-current="true"]');
      await original.waitFor();
      assert.match(await original.innerText(),/把校样发给编辑.*待确认/);
      assert.ok(await original.evaluate(el=>document.activeElement===el));
      await capture("10-original");
      await button("返回").click();
      await button("撤销导入").click();
      await action("entry.undo",button("确认"));
      assert.equal((await entries(tasks)).count,0);
      assert.ok((await api("?view=run&id="+report.id)).attempts[0].output.includes("待确认"));
    });
    await step("paste-spreadsheet-text-without-reading-device-clipboard",async()=>{
      await button("导入记录").click();
      await button("粘贴表格").click();
      await fill("表格内容","事项\t截止日期\t备注\n整理稿件\t"+today()+'\t"第一行\n第二行"');
      await button("选择数据行").click();
      assert.equal(await field("导入到").inputValue(),tasks.id);
      await button("对应到已有字段").click();
      await action("entry.preview",button("核对数据"));
      await action("entry.import",button("确认导入 1 条"));
      await cells("整理稿件").waitFor();
      const data=await entries(tasks);
      assert.equal(data.count,1);
      assert.equal(data.rows[0].values.进度,"待办");
      assert.equal(data.rows[0].values.备注,"第一行\n第二行");
      assert.equal(data.rows[0].fromTable,undefined);
      await capture("11-pasted");
    });
  },
};
