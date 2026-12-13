import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { fixtureBrowserPid,menuDialog } from "../browser-menu-dialog.mjs";
import { studioPage } from "./studio.mjs";

export const studioBatch={
  id:"studio-batch",
  scope:"Windows development desktop, local app actions, durable queue and native workbook save.",
  coverage:["choose rows in order from a filtered table","correct one input and run a sample","restart before review",
    "release one or all","verify workbook and excluded columns","reply in the original task","cancel remainder"],
  limits:["sample CSV","no remote model, device or external tools"],
  async run(context) {
    assert.equal(process.platform,"win32","This scenario uses a Windows Save dialog");
    const {step,directory,waitUntil}=context;
    const board=await studioPage(context);
    const {dialog,section,button,fill,make,action,open,api,capture}=board;
    const label=name=>dialog().getByLabel(name,{exact:true});
    const picker=()=>dialog().getByRole("region",{name:"选择运行记录"});
    const controls=state=>dialog().locator('[data-batch-controls="'+state+'"]');
    const entries=app=>api("?view=entries&id="+app.id);
    const get=batch=>api("?view=batch&id="+batch.id);
    const ready=()=>action("batch.preview",button("检查运行范围"));
    const start=()=>action("batch.start",button("只运行第一条"));
    const update=name=>action("batch.control",button(name));
    const hidden=/私有字段|PRIVATE_|夜航|未选择/;
    let target,review,source,first,second;
    async function narrow(name,width=390) {
      const page=board.page();
      const cdp=await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:840,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(w=>innerWidth===w,width);
        await capture(name);
        const outside=await dialog().evaluate(root=>Array.from(root.querySelectorAll("button,input,textarea,select,summary")).filter(el=>{
          if (!el.offsetWidth || el.closest("table,nav")) return false;
          const r=el.getBoundingClientRect();
          return r.left < -1 || r.right>innerWidth+1;
        }).map(el=>el.getAttribute("aria-label") || el.textContent.slice(0,60)));
        assert.deepEqual(outside,[],name);
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride");
        await cdp.detach();
        await page.waitForFunction(()=>innerWidth>700);
      }
    }
    await step("create-two-destinations-and-source-table",async()=>{
      await button("全部模板").click();
      target=await make("pen");
      await section("apps");
      await button("新建应用").click();
      review=await make("list");
      await section("apps");
      await button("从表格创建").click();
      const csv="作品,篇名,字数,私有字段\n"+[
        "纸船,灯塔,2000,PRIVATE_A","纸船,落潮,待核,PRIVATE_B","夜航,未选择,3000,PRIVATE_D",
        "纸船,回港,2500,PRIVATE_C","纸船,晚钟,1500,PRIVATE_E",
      ].join("\n");
      await dialog().locator('input[type="file"]').setInputFiles({name:"出版进度.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
      await fill("应用名称","出版进度");
      const preview=await action("table.preview",button("核对数据"));
      assert.equal(preview.count,5);
      source=await action("table.create",button("创建并导入 5 条"));
      await fill("搜索记录和备注","纸船");
      await label("排序").selectOption("old");
      await button("批量运行").click();
      await picker().getByText("回港",{exact:true}).waitFor();
      assert.equal(await picker().getByRole("checkbox").count(),4);
      assert.doesNotMatch(await picker().innerText(),/夜航/);
      for (const chapter of ["灯塔","落潮","晚钟","回港"]) {
        await picker().getByRole("row").filter({hasText:chapter}).getByRole("checkbox").check();
      }
      await dialog().getByText(/已创建应用并导入/).waitFor({state:"hidden"});
      await capture("02-pick");
    });
    await step("map-shared-columns-and-repair-one-row",async()=>{
      await button("选择处理应用").click();
      await label("处理应用").selectOption(target.id);
      assert.equal(await label("输入来源 · 作品").inputValue(),"作品");
      assert.equal(await label("输入来源 · 字数").inputValue(),"字数");
      await label("输入来源 · 章节").selectOption("篇名");
      await fill("千字单价","35");
      await capture("03-link");
      await narrow("04-map-compact");
      await button("逐条核对").click();
      assert.ok(await button("检查运行范围").isDisabled());
      const invalid=dialog().locator('[data-review-position="2"]');
      assert.match(await invalid.innerText(),/待核/);
      await invalid.getByRole("button",{name:"修改"}).click();
      assert.equal(await label("字数").inputValue(),"待核");
      await fill("字数","1800");
      await button("收起").click();
      await button("用第 2 条试跑").click();
      await dialog().getByText("纸船 · 落潮",{exact:true}).waitFor();
      await capture("05-review");
      const test=await ready();
      assert.equal(test.modelSteps,0);
      assert.deepEqual(test.rows.map(r=>r.章节),["落潮","灯塔","晚钟","回港"]);
      assert.doesNotMatch(JSON.stringify(test),hidden);
      await button("只运行第一条").scrollIntoViewIfNeeded();
      await capture("06-scope");
      first=await start();
      assert.equal(first.through,1);
      await controls("held").waitFor();
      await dialog().locator("[data-batch-receipt]").getByText(/预估稿费 63 元/).waitFor();
      const snapshot=await get(first);
      assert.equal(snapshot.completed,1);
      assert.equal(snapshot.held,true);
      assert.deepEqual(snapshot.runs.map(r=>r.state),["completed","queued","queued","queued"]);
      assert.equal((await entries(target)).count,1);
      assert.equal((await entries(source)).rows.find(r=>r.values.篇名==="落潮").values.字数,"待核");
      assert.doesNotMatch(JSON.stringify(snapshot),hidden);
      await capture("07-sample");
      await narrow("08-sample-compact",320);
    });
    await step("restart-while-held-and-release-only-the-second",async()=>{
      await board.restart();
      await open();
      await button("集中处理").click();
      await dialog().locator('[data-page="inbox"] [data-batch-row="'+first.id+'"]').waitFor();
      const home=await api();
      assert.equal(home.batchReview.count,1);
      assert.equal(home.today.attention,1);
      assert.equal((await entries(target)).count,1);
      await capture("09-queue");
      await dialog().locator("[data-batch-row]").click();
      await controls("held").waitFor();
      await button("查看输入").click();
      await dialog().getByText(/这条记录按批次顺序等待/).waitFor();
      assert.equal(await button("继续任务").count(),0);
      await button("查看批次").click();
      const release=await update("只运行下一条");
      assert.equal(release.through,2);
      await dialog().locator("[data-batch-receipt]").getByText(/预估稿费 70 元/).waitFor();
      assert.equal((await entries(target)).count,2);
      assert.equal((await get(first)).held,true);
      await capture("10-second");
      await button("运行余下 2 条").click();
      await button("取消").click();
      assert.equal((await get(first)).through,2);
      await button("运行余下 2 条").click();
      const rest=await update("依次运行");
      assert.equal(rest.through,4);
      await dialog().getByText("全部完成",{exact:true}).waitFor();
      const final=await get(first);
      assert.equal(final.completed,4);
      assert.deepEqual(final.runs.map(r=>r.id),first.runs.map(r=>r.id));
      assert.equal((await entries(target)).count,4);
      assert.equal((await api()).today.attention,0);
      await capture("11-finished");
    });
    await step("export-completed-batch-through-native-save",async()=>{
      const pid=await fixtureBrowserPid(context.getBrowser());
      const dest=join(directory,"royalties.xlsx");
      await button("导出批次").click();
      const include=dialog().getByRole("checkbox",{name:"附上每条任务的输入列"});
      assert.ok(!await include.isChecked());
      await include.check();
      await capture("12-export");
      await button("Excel 工作簿").click();
      await menuDialog(pid,"save-export",directory,dest);
      const file=await waitUntil(()=>readFile(dest).catch(()=>false),"Excel batch report");
      const zip=await JSZip.loadAsync(file,{checkCRC32:true});
      const xml=await zip.file("xl/worksheets/sheet1.xml").async("string");
      assert.match(xml,/输入 · 千字单价/);
      assert.match(xml,/落潮 已登记/);
      assert.match(xml,/预估稿费 87\.5 元/);
      assert.match(xml,/<v>1800<\/v>/);
      assert.doesNotMatch(xml,hidden);
      assert.doesNotMatch(xml,/<f[\s>]/);
      assert.match(await zip.file("xl/worksheets/sheet2.xml").async("string"),/已完成/);
      await button("关闭导出").click();
    });
    await step("review-the-original-task-and-stop-the-remaining-rows",async()=>{
      await section("apps");
      await button(/出版进度/).first().click();
      await button("记录").click();
      await button("批量运行").click();
      await button("选择本页").click();
      await button("选择处理应用").click();
      await label("处理应用").selectOption(review.id);
      await label("输入来源 · 今天的进展").selectOption("篇名");
      await button("逐条核对").click();
      await ready();
      second=await start();
      assert.equal(second.size,5);
      await controls("waiting").waitFor();
      await capture("13-waiting");
      await button("处理这条").click();
      await fill("你的答复","核对签约章节和稿费");
      await action("run.control",button("提交并继续"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await button("查看批次").click();
      await controls("held").waitFor();
      await button("运行余下 4 条").click();
      await update("依次运行");
      await controls("waiting").waitFor();
      await capture("13a-ready-to-hold");
      const paused=await update("暂停后续记录");
      assert.equal(paused.through,2);
      assert.equal(paused.next.state,"waiting");
      await button("处理这条").click();
      await fill("你的答复","再看一次分成明细");
      await action("run.control",button("提交并继续"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      await button("查看批次").click();
      await controls("held").waitFor();
      await button("运行余下 3 条").waitFor();
      assert.equal((await entries(review)).count,2);
      await button("停止整批").click();
      await capture("14-cancel");
      const receipt=await update("确认");
      assert.equal(receipt.completed,2);
      assert.equal(receipt.cancelled,3);
      await dialog().getByText("批次已结束",{exact:true}).waitFor();
      assert.equal((await entries(review)).count,2);
      await section("tasks");
      await button("运行批次").click();
      await dialog().locator("[data-batch-history]").waitFor();
      await dialog().locator('[data-batch-row="'+second.id+'"]').waitFor();
      assert.equal(await dialog().locator("[data-batch-row]").count(),2);
      await capture("15-history");
      assert.equal((await api("?view=batches&held=1")).length,0);
      assert.equal((await api("?view=batches")).length,2);
      assert.equal((await entries(source)).count,5);
    });
  },
};
