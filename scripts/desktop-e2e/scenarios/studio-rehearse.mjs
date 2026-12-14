import assert from "node:assert/strict";
import { narrowStudio,studioPage } from "./studio.mjs";

export const studioRehearse={
  id:"studio-rehearse",
  scope:"Isolated desktop. Preview with UI-entered examples, then separate local manuscript and split-payment entries.",
  coverage:["read-only trial and keyboard return","formula, row and final output","copy inputs without overwriting",
    "no model, file or tool calls","conditional save","review gate and synthetic agent results","discard later samples","safe handling of errors",
    "split payments, exact zero and conditional branches, edit and recalculate the remainder"],
  limits:["synthetic form data","no actual model or agent calls","360 px via Chromium emulation"],
  async run(context) {
    const {step,page}=context;
    const board=await studioPage(context);
    const {dialog,button,section,action,capture,fill,api}=board;
    const trial=()=>dialog().locator("[data-trial]");
    const trigger=()=>dialog().locator("[data-preview-flow]");
    const item=n=>trial().locator('[data-trial-line="'+n+'"]');
    const output=()=>trial().locator("[data-trial-output]");
    const panel=n=>trial().locator('[data-trial-detail="'+n+'"]');
    const field=name=>trial().getByLabel(name,{exact:true});
    const open=async()=>{await trigger().click();await trial().waitFor();};
    const close=async()=>{
      await page.keyboard.press("Escape");
      await trial().waitFor({state:"hidden"});
      await trigger().waitFor();
    };
    const requests=[];
    let previewing=false;
    page.on("request",req=>{
      const {pathname}=new URL(req.url());
      if (previewing && /^(?:\/api\/(?:studio|agent|models?|files|harmony|sessions))(?:\/|$)/.test(pathname) &&
        (req.method()!=="GET" || /^\/api\/(files|harmony)(?:\/|$)/.test(pathname))) {
        requests.push(req.method()+" "+pathname);
      }
    });
    const show=async(name,values)=>{
      await field(name).fill(values);
      await button("用示例继续").click();
    };
    const read=async spec=>{
      await section("apps");
      await dialog().locator('input[type="file"]').setInputFiles({
        name:"sample.piora.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify({format:"piora.app",version:spec.steps.some(step=>step.checks)?2:1,spec})),
      });
      await dialog().locator('[data-page="editor"]').waitFor();
      await trigger().waitFor();
    };
    const data={作品:"小城",章节:"第五章 雨",字数:"2400",千字单价:"35"};
    let app,real,estimate;
    await step("draft-without-a-save-or-run",async()=>{
      await dialog().locator('[data-template="pen"]').click();
      await trigger().waitFor();
      previewing=true;
      await open();
      for(const [k,v] of Object.entries(data)) await field(k).fill(v);
      await button("查看推演").click();
      await panel(3).waitFor();
      estimate=await output().textContent();
      assert.match(estimate,/预估稿费 84 元/);
      await capture("02-estimate");
      await item(1).click();
      assert.equal(await output().textContent(),"84");
      await item(2).click();
      const values=trial().locator("[data-trial-values]");
      assert.equal(await values.getByText("84",{exact:true}).count(),1);
      await capture("03-row");
      await narrowStudio({...board,capture:async name=>{
        const pane=panel(2).getByRole("region");
        await page.keyboard.press("Shift+Tab");
        assert.ok(await item(3).evaluate(el=>document.activeElement===el));
        await page.keyboard.press("Tab");
        assert.ok(await pane.evaluate(el=>document.activeElement===el &&
          el.tabIndex===0 && getComputedStyle(el).outlineStyle!=="none"));
        await page.keyboard.press("End");
        await context.waitUntil(()=>pane.evaluate(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-1),
          "review last field via keyboard");
        await capture(name);
      }},"04-small",360);
      await close();
      assert.equal(await dialog().getByLabel("字数",{exact:true}).inputValue(),"");
      assert.ok(await trigger().evaluate(node=>document.activeElement===node));
      previewing=false;
      const state=await api();
      assert.equal(state.apps.length,0);
      assert.equal(state.runs.length,0);
      assert.deepEqual(requests,[]);
    });
    await step("another-price-in-the-trial-does-not-touch-the-real-form",async()=>{
      app=await action("app.save",dialog().locator("[data-save-app]"));
      for(const [k,v] of Object.entries(data)) await fill(k,v);
      previewing=true;
      await open();
      assert.equal(await output().textContent(),estimate);
      await button("修改试填").click();
      await field("字数").fill("2600");
      await button("查看推演").click();
      assert.match(await output().textContent(),/预估稿费 91 元/);
      await close();
      previewing=false;
      assert.equal(await dialog().getByLabel("字数",{exact:true}).inputValue(),"2400");
      assert.equal((await api("?view=entries&id="+app.id)).count,0);
      assert.deepEqual(requests,[]);
      real=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      assert.equal((await api("?view=run&id="+real.id)).attempts.at(-1).output,estimate);
      assert.equal((await api("?view=entries&id="+app.id)).count,1);
    });
    await step("review-model-inputs-and-required-checks-without-services",async()=>{
      await read({title:"交稿前核对",fields:[{kind:"text",name:"书名",required:true},{kind:"text",name:"审阅人"}],steps:[
        {kind:"text",title:"准备",text:"校对 {{书名}} · {{@event}}"},
        {kind:"search",title:"查找说明",text:"蓝色船票"},
        {kind:"agent",title:"对照原稿",text:"{{@1}} / {{@2}}",checks:["git diff --check"]},
        {kind:"confirm",title:"请编辑确认",text:"校样意见 {{@3}}"},
        {kind:"record",title:"登记稿件",text:"{{@3}}",when:{slot:"@4",op:"eq",value:"可交"}},
        {kind:"prompt",title:"撰写摘要",text:"{{@1}} · 近期 {{@rows}}"},
        {kind:"report",title:"回执",text:"待交稿件 · {{@last}}"},
      ]});
      await button("选择引用列").click();
      const settings=dialog().locator("[data-recent-editor]");
      for (const name of ["书名","审阅人",/附上记录备注/]) await settings.getByRole("checkbox",{name}).check();
      previewing=true;
      await open();
      await field("书名").fill("纸船");
      await field("审阅人").fill("PRIVATE_REVIEWER");
      await field("模拟触发内容").fill("末次修订");
      await button("查看推演").click();
      await panel(2).waitFor();
      assert.ok(await item(3).isDisabled());
      await show("示例返回","封底为蓝色船票");
      await panel(3).waitFor();
      assert.equal(await panel(3).locator("[data-trial-instruction]").textContent(),"校对 纸船 · 末次修订 / 封底为蓝色船票");
      assert.doesNotMatch(await panel(3).innerText(),/PRIVATE_REVIEWER|命令检查通过/);
      assert.match(await panel(3).innerText(),/git diff --check/);
      assert.match(await panel(3).locator("[data-trial-fields]").innerText(),/书名/);
      await capture("05-agent");
      await show("示例返回","封底需要补页码");
      await panel(4).waitFor();
      assert.ok(await button("用示例继续").isDisabled());
      await show("示例答复","暂缓");
      await panel(6).waitFor();
      assert.equal(await item(5).getAttribute("data-preview-state"),"skipped");
      assert.match(await panel(6).locator("[data-trial-instruction]").textContent(),/近期 \[\]$/);
      await item(5).click();
      await panel(5).locator('[data-trial-match="false"]').waitFor();
      await capture("06-skipped");
    });
    await step("replace-a-sample-and-rebuild-only-the-possible-path",async()=>{
      await item(4).click();
      await button("修改示例").click();
      await field("示例答复").fill("可交");
      await button("更新并重新推演").click();
      await panel(6).waitFor();
      assert.equal(await item(5).getAttribute("data-preview-state"),"calculated");
      await panel(6).locator("[data-trial-history]").waitFor();
      const instruction=await panel(6).locator("[data-trial-instruction]").textContent();
      assert.match(instruction,/PRIVATE_REVIEWER/);
      assert.match(await panel(6).locator("[data-trial-fields]").innerText(),/书名、审阅人/);
      await panel(6).getByText(/包含示例返回，来自步骤 3/).waitFor();
      assert.doesNotMatch(instruction,/小城|第五章 雨/);
      await capture("07-data");
      await show("示例返回","校样已归档");
      await panel(7).waitFor();
      assert.equal(await output().textContent(),"待交稿件 · 校样已归档");
      assert.ok(await trial().locator('[data-trial-end="true"]').isVisible());
      await capture("08-result");
      await item(3).click();
      await button("修改示例").click();
      await field("示例返回").fill("仍需修改");
      await button("更新并重新推演").click();
      await panel(4).waitFor();
      assert.equal(await field("示例答复").inputValue(),"");
      assert.ok(await item(5).isDisabled());
      assert.ok(await item(7).isDisabled());
      await close();
      previewing=false;
      assert.deepEqual(requests,[]);
    });
    await step("bad-calculation-stops-before-save",async()=>{
      await read({title:"单价",steps:[
        {kind:"calculate",title:"计算",text:"24 / 0"},
        {kind:"record",title:"保存记录",text:"{{@1}}"},
      ]});
      previewing=true;
      await open();
      await panel(1).getByRole("alert").waitFor();
      assert.ok(await item(2).isDisabled());
      await capture("09-error");
      await button("关闭试跑预览").click();
      await trial().waitFor({state:"hidden"});
      previewing=false;
      const state=await api();
      assert.deepEqual(state.apps.map(a=>a.id),[app.id]);
      assert.deepEqual(state.runs.map(r=>r.id),[real.id]);
      assert.equal((await api("?view=entries&id="+app.id)).rows[0].values.字数,"2400");
      assert.deepEqual(requests,[]);
    });
    await step("trial-and-live-settlement-match-with-exact-decimals",async()=>{
      await read({title:"分笔收款",fields:["约定","定金","尾款"].map(name=>({name,kind:"number",required:true})),steps:[
        {kind:"calculate",title:"算差额",text:"{{约定}} - {{定金}} - {{尾款}}",column:"差额"},
        {kind:"text",title:"结清",text:"已结清",when:{slot:"@1",op:"eq",value:"0"}},
        {kind:"text",title:"待收",text:"待收款",when:{slot:"@1",op:"gt",value:"0"}},
        {kind:"text",title:"多收",text:"请核对多收款项",when:{slot:"@1",op:"lt",value:"0"}},
        {kind:"record",title:"记录",text:"登记时{{@last}}，差额 {{@1}} 元。"},
        {kind:"report",title:"收款结果",text:"{{@5}}"},
      ]});
      const payment=await action("app.save",dialog().locator("[data-save-app]"));
      const ledger=()=>api("?view=entries&id="+payment.id);
      await fill("约定","199.99");
      await fill("定金","100");
      await fill("尾款","99.99");
      previewing=true;
      await open();
      await panel(6).waitFor();
      const receipt="登记时已结清，差额 0 元。";
      assert.equal(await output().textContent(),receipt);
      for(const n of [3,4]) assert.equal(await item(n).getAttribute("data-preview-state"),"skipped");
      await item(1).click();
      assert.equal(await output().textContent(),"0");
      await capture("10-balance");
      await close();
      previewing=false;
      assert.deepEqual(requests,[]);
      assert.equal((await ledger()).count,0);
      const task=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await dialog().getByText(receipt,{exact:true}).first().waitFor();
      const result=await api("?view=run&id="+task.id);
      assert.deepEqual(result.attempts.map(a=>a.state),["done","done","skipped","skipped","done","done"]);
      assert.equal(result.attempts.at(-1).output,receipt);
      assert.equal((await ledger()).rows[0].values.差额,"0");
      await capture("11-settled");
      await button("查看本次记录").click();
      await button("编辑记录").click();
      await fill("尾款","99.98");
      await dialog().getByText("差额 · 0.01",{exact:true}).waitFor();
      await action("entry.save",button("保存记录"));
      await dialog().getByText("0.01",{exact:true}).waitFor();
      const edited=await ledger();
      assert.equal(edited.count,1);
      assert.equal(edited.rows[0].values.差额,"0.01");
      assert.equal(edited.rows[0].note,receipt);
      assert.equal(edited.totals.find(v=>v.name==="差额").sum,0.01);
      await capture("12-due");
    });
  },
};
