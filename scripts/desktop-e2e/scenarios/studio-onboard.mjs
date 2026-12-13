import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";

export const studioOnboard = {
  id: "studio-onboard",
  scope: "Real Electron, a clean profile and no credentials",
  coverage: ["form from typed columns", "switch between independent drafts", "return from settings",
    "quick entry, board and calendar", "narrow first use", "no design requests"],
  limits: ["local input, no credential changes", "emulated viewport", "no packaged build"],
  async run(context) {
    const { page, step, waitUntil } = context;
    const { dialog, button, fill, action, api, capture, section } = await studioPage(context);
    const outline = () => dialog().getByLabel("应用名和列名",{exact:true});
    const ask = () => dialog().getByLabel("描述要做的应用",{exact:true});
    const open = () => page.locator("dialog[data-studio][open]");
    const back = () => page.getByRole("button",{name:"返回工作室",exact:true});
    const quick = () => dialog().locator("[data-quick-app]");
    const request = "做一个读书笔记应用，能看每本书的阅读天数。";
    const guide = "借书登记：书名、借阅人、归还日期、押金、状态[借出/已还]、备注";
    const secret = "尚未整理的借阅备注";
    let designCalls = 0, listReads = 0;
    page.on("request",r=>{
      const path = new URL(r.url()).pathname;
      if (path==="/api/studio" && r.method()==="POST" && r.postDataJSON()?.action==="app.design") designCalls++;
      if (path==="/api/models" && r.method()==="GET") listReads++;
    });
    await step("create-local-outline-without-model",async()=>{
      await button("填入示例").click();
      assert.equal(await outline().inputValue(),guide);
      await outline().fill(guide+"、书名");
      await dialog().getByText(/列名重复/).waitFor();
      assert.equal(await button("预览表单").isDisabled(),true);
      await outline().fill(guide);
      const preview = dialog().locator("[data-outline-preview]");
      await preview.waitFor();
      assert.deepEqual(await preview.locator("small").allTextContents(),["短文本","短文本","日期","数字","单选","长文本"]);
      await capture("02-outline");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        await capture("03-narrow");
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride");
        await cdp.detach();
      }
      await button("从表格创建").click();
      await button("返回").click();
      assert.equal(await outline().inputValue(),guide);
    });
    await step("settings-return-preserves-text-focus-and-privacy",async()=>{
      await button("AI 设计").click();
      assert.equal(await ask().inputValue(),"");
      const typed = "帮我登记每章字数，自动计算稿费";
      await ask().fill(typed);
      await button("试用写作台账").click();
      assert.equal(await dialog().getByLabel(/^应用名称/).inputValue(),"写作台账");
      await button("返回").click();
      assert.equal(await ask().inputValue(),typed);
      await ask().fill(request);
      await dialog().getByText(/暂无可用模型/).waitFor();
      assert.equal(await button("生成草稿").isDisabled(),true);
      await ask().press("Control+Enter");
      await capture("04-no-model");
      await button("模型设置").click();
      await page.locator('[data-settings-page="models"]').waitFor();
      assert.equal(await open().count(),0);
      const previous = listReads;
      await back().click();
      await open().waitFor();
      await waitUntil(()=>listReads>previous,"refresh local model list on return");
      assert.equal(await ask().inputValue(),request);
      assert.equal(await button("模型设置").evaluate(el=>document.activeElement===el),true);
      await button("本地建表").click();
      assert.equal(await outline().inputValue(),guide);
      await outline().press("Control+Enter");
      await dialog().locator("[data-page=editor]").waitFor();
      assert.equal(await dialog().getByLabel("修改要求",{exact:true}).inputValue(),"");
      assert.equal((await api()).apps.length,0);
      assert.equal(designCalls,0);
    });
    let app;
    await step("return-from-model-settings-to-unsaved-editor",async()=>{
      await fill(/^应用名称/,"书房借阅簿");
      await button("连接与用量").click();
      await button("配置模型").click();
      await back().waitFor();
      await page.keyboard.press("Escape");
      await open().waitFor();
      assert.equal(await button("连接与用量").getAttribute("aria-pressed"),"true");
      await button("表单").click();
      assert.equal(await dialog().getByLabel(/^应用名称/).inputValue(),"书房借阅簿");
      await capture("05-editor");
      app = await action("app.save",dialog().locator("[data-save-app]"));
      assert.deepEqual(app.spec.steps.map(s=>s.kind),["record"]);
      assert.deepEqual(app.spec.fields.map(f=>f.kind),["text","text","date","number","choice","multiline"]);
      assert.deepEqual(app.spec.fields[4].choices,["借出","已还"]);
    });
    await step("one-entry-and-private-home",async()=>{
      const today = (await api()).today.date;
      await fill("书名","海港纪事");
      await fill("借阅人","林同学");
      await fill("归还日期",today);
      await fill("押金","32.50");
      await dialog().getByLabel("状态",{exact:true}).selectOption("借出");
      await fill("备注",secret);
      await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      const rows = (await api("?view=entries&id="+app.id)).rows;
      assert.equal(rows.length,1);
      assert.equal(rows[0].values.备注,secret);
      assert.equal(rows[0].values.状态,"借出");
      await section("today");
      await quick().getByRole("button",{name:"记录 · 1"}).waitFor();
      assert.doesNotMatch(await dialog().innerText(),/尚未整理|林同学|海港纪事/);
      const stats = await api("?view=activity&apps="+app.id);
      assert.deepEqual(stats[app.id],{count:1,updated:rows[0].updated,snapshot:1});
      await capture("06-home");
    });
    await step("quick-actions-open-the-intended-views",async()=>{
      await quick().getByRole("button",{name:"看板"}).click();
      await dialog().locator('[data-lane="借出"] [data-entry-card]').getByText("海港纪事",{exact:true}).waitFor();
      await button("返回").click();
      await quick().getByRole("button",{name:"日历"}).click();
      await dialog().locator("[data-calendar-entry]").filter({hasText:"海港纪事"}).waitFor();
      await capture("07-calendar");
      await button("返回").click();
      await quick().getByRole("button",{name:/记录 · 1/}).click();
      await dialog().getByRole("cell",{name:"林同学",exact:true}).waitFor();
      await button("返回").click();
      await quick().getByRole("button",{name:/书房借阅簿/}).click();
      await dialog().locator("[data-run-app]").waitFor();
      assert.equal(await dialog().getByLabel("书名",{exact:true}).inputValue(),"");
      assert.equal(designCalls,0);
      assert.equal((await api()).runs.length,1);
    });
  },
};
