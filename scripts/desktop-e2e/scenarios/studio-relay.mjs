import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";

export const studioRelay = {
  id:"studio-relay",
  scope:"Two local apps. A real Electron restart with one unapproved task and a second result waiting in SQLite.",
  coverage:["set up a future transfer from a single handoff", "FIFO across restart", "review, edit and provenance",
    "unreviewed runs cannot write", "local auto mode", "archive revokes grant"],
  limits:["synthetic chapters","no model or attached phone","no release package"],
  async run(context) {
    const { step,waitUntil }=context;
    const board=await studioPage(context);
    const { dialog,section,button,fill,make,action,open,api,capture }=board;
    const field=label=>dialog().getByLabel(label,{exact:true});
    const incoming=()=>dialog().getByRole("textbox",{name:"即将使用的文字",exact:true});
    const checkbox=label=>dialog().getByRole("checkbox",{name:label});
    const state=name=>dialog().locator('[data-run-state="'+name+'"]');
    const receipt=id=>api("?view=run&id="+id);
    const entries=()=>api("?view=entries&id="+target.id);
    const status=async()=>(await api()).rules.find(item=>item.id===rule.id);
    const revised="《秋信》第八章 · 交付校样前核对船期";
    let source,target,rule,first,second,pending;
    async function nextChapter(chapter) {
      await section("apps");
      await button(/写作台账/).click();
      await fill("作品","秋信");
      await fill("章节",chapter);
      await fill("字数","2600");
      await fill("千字单价","30");
      const result=await action("run.start",dialog().locator("[data-run-app]"));
      await state("completed").waitFor();
      return result;
    }
    await step("start-from-a-manual-receipt-without-replaying-it",async()=>{
      await button("全部模板").click();
      target=await make("calendar");
      await section("apps");
      await button("新建应用").click();
      source=await make("pen");
      await nextChapter("第七章 · 启航");
      await button("交给应用").click();
      await field("目标应用").selectOption(target.id);
      await field("填入参数").selectOption("备注");
      await button("设置今后自动接收").click();
      assert.equal(await field("从哪个应用接收").inputValue(),source.id);
      assert.equal(await field("结果填入").inputValue(),"备注");
      assert.equal(await field("接到结果后").inputValue(),"review");
      assert.equal(await field("备注").count(),0);
      await fill("规则名称","每章登记后，安排校样");
      await fill("事项","交稿前核对校样");
      await fill("截止日期","2026-12-21");
      const ack=checkbox(/已核对来源和接收步骤/);
      await ack.check();
      await fill("每日触发上限","5");
      assert.equal(await ack.isChecked(),false);
      await ack.check();
      await dialog().locator("[data-relay-settings]").evaluate(el=>el.scrollIntoView({block:"center"}));
      await capture("02-connection");
      rule=await action("rule.enable",button("启用规则"));
      await button("编辑规则").waitFor();
      assert.equal(rule.trigger.mode,"review");
      assert.equal(Object.hasOwn(rule.inputs,"备注"),false);
      assert.equal((await status()).pending,undefined);
      assert.equal((await api()).runs.length,1);
    });
    await step("queue-two-in-order",async()=>{
      first=await nextChapter("第八章 · 雨声");
      second=await nextChapter("第九章 · 邮筒");
      await waitUntil(async()=>{
        const item=await status();
        return !!item.inFlight && item.pending?.runId===second.id;
      },"one task paused and a second completion queued");
      pending=(await status()).inFlight;
      assert.equal((await receipt(pending)).parent.id,first.id);
      assert.equal((await receipt(pending)).reason,"relayReview");
      assert.equal((await entries()).count,0);
      await section("rules");
      await button("查看下一条原文").waitFor();
      await button("查看当前任务").waitFor();
      await dialog().getByText("排队中 1",{exact:true}).waitFor();
      await capture("03-queued");
    });
    await step("restart-without-admitting-or-skipping-anything",async()=>{
      await board.restart();
      await open();
      await section("rules");
      await button("查看当前任务").click();
      const r=await status();
      assert.equal(r.inFlight,pending);
      assert.deepEqual(r.pending,{count:1,runId:second.id});
      assert.match(await incoming().inputValue(),/雨声/);
      assert.equal(await button("继续任务").count(),0);
      assert.equal((await entries()).count,0);
      await incoming().fill(revised);
      await button("还原原文").click();
      assert.match(await incoming().inputValue(),/雨声/);
      await incoming().fill(revised);
      await capture("04-review");
      await action("run.control",button("确认并运行"));
      await state("completed").waitFor();
      assert.equal((await receipt(first.id)).children[0].verbatim,false);
      assert.equal((await entries()).rows[0].values.备注,revised);
      assert.match(await dialog().locator("[data-relay-receipt]").innerText(),/已核对.*已修改/);
      await capture("05-receipt");
    });
    await step("review-next-result-verbatim",async()=>{
      await waitUntil(async()=>{
        const item=await status();
        return !!item.inFlight && item.inFlight!==pending && !item.pending;
      },"second task awaiting review");
      await section("tasks");
      await dialog().locator('[data-studio-run="'+(await status()).inFlight+'"]').click();
      assert.match(await incoming().inputValue(),/邮筒/);
      await action("run.control",button("确认并运行"));
      await state("completed").waitFor();
      const result=await receipt(second.id);
      assert.equal(result.children.length,1);
      assert.equal(result.children[0].verbatim,true);
      assert.equal((await entries()).count,2);
    });
    await step("explicit-local-grant-and-automatic-revocation",async()=>{
      await section("rules");
      await button("编辑规则").click();
      await field("接到结果后").selectOption("local");
      await checkbox(/已核对输入和所有步骤/).check();
      rule=await action("rule.enable",button("启用规则"));
      assert.equal(rule.trigger.mode,"local");
      const third=await nextChapter("第十章 · 归航");
      await waitUntil(async()=>(await entries()).count===3,"automatic local record");
      const item=await receipt(third.id);
      assert.equal(item.children.length,1);
      assert.equal((await receipt(item.children[0].id)).relay.mode,"local");
      assert.equal((await entries()).rows.filter(row=>row.values.备注.includes("归航")).length,1);
      await button("打开应用").click();
      await button("归档").click();
      await action("app.flag",button("确认"));
      await section("rules");
      await dialog().getByText(/来源应用已更新或归档/).waitFor();
      assert.equal((await status()).enabled,false);
      assert.equal((await api()).runs.length,7);
      await button("执行记录").click();
      await dialog().locator("[data-studio-run]").first().waitFor();
      const rows=await dialog().locator("[data-studio-run]").allTextContents();
      assert.equal(rows.length,3);
      for (const value of [revised,"邮筒","归航"]) assert.equal(rows.filter(row=>row.includes(value)).length,1);
      await section("today");
      for (const value of [revised,"邮筒","归航"]) assert.ok(!(await dialog().innerText()).includes(value));
      await section("rules");
      await button("执行记录").click();
      await dialog().locator("[data-studio-run]").first().waitFor();
      await capture("06-revoked");
    });
  },
};
