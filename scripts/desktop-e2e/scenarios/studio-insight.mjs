import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { fixtureBrowserPid, menuDialog } from "../browser-menu-dialog.mjs";
import { studioPage } from "./studio.mjs";
import { checkTimeAxis } from "../time-axis.mjs";

export const studioInsight = {
  id: "studio-insight",
  scope: "Real Electron, private studio, CSV, local charts and Excel export",
  coverage: ["change date basis, metric and goal","signed trend and keyboard controls",
    "follow exact groups to records and original workbook values","opt in, reload and remove the home goal",
    "update a goal after an edit and an undo","narrow desktop","full-width date targets and one keyboard stop per chart"],
  limits: ["test data and real native save dialog","no model or installed office application","emulated narrow viewport"],
  async run(context) {
    const { step,page,directory,waitUntil } = context;
    const { dialog,button,section,fill,action,capture,api,open } = await studioPage(context);
    const date = (await api()).today.date.slice(0,7);
    const choose = (name,value)=>dialog().getByRole("combobox",{name,exact:true}).selectOption(value);
    const summary = ()=>dialog().locator("[data-insight-summary]");
    const scope = ()=>dialog().locator("[data-entry-scope]");
    const quick = ()=>dialog().locator("[data-quick-app]");
    const bar = day=>dialog().locator('[data-bar-date="'+date+'-'+day+'"]');
    const cell = name=>dialog().getByRole("cell",{name,exact:true});
    const actual = value=>summary().getByText(value,{exact:true}).first().waitFor();
    const queries = [];
    page.on("request",r=>{
      const u=new URL(r.url());
      if (u.pathname==="/api/studio") queries.push(u.search);
    });
    let app;
    await step("local-figures-and-date-axis",async()=>{
      const csv = "日期,作品,章节,字数,稿费\n"+[
        "03,纸船,松林,800,28", "07,纸船续篇,放晴,1200,42", "09,纸船,湖中,3200,112", "14,纸船续篇,还款,900,-12.5",
        "18,夜航,两岸,2300,80.5", "20,沿河,旅舍,2000,70", "23,纸船,潮声,1500,52.5", "26,夜航,夜市,1700,59.5",
      ].map(line=>date+"-"+line).join("\n");
      await button("从表格创建").click();
      await dialog().locator('input[type="file"]').setInputFiles({name:"写作月报.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
      await fill("应用名称","写作月报");
      const preview=await action("table.preview",button("核对数据"));
      assert.equal(preview.count,8);
      app=await action("table.create",button("创建并导入 8 条"));
      await button("统计").click();
      await actual("13,600");
      await choose("日期依据","日期");
      await choose("分组字段","作品");
      await bar("09").waitFor();
      assert.equal((await api()).apps[0].insight,undefined);
      await actual("1,700");
      await fill("周期目标","16000");
      await actual("85%");
      await capture("02-overview");
      await checkTimeAxis(page,dialog);
      // Frame the filters and the complete chart together in the desktop guide.
      await dialog().getByText("统计指标",{exact:true}).evaluate(label=>{
        const panel=label.closest("main");
        const chart=panel.querySelector("[data-insight-timeline]");
        const start=label.getBoundingClientRect().top;
        const space=panel.clientHeight-(chart.getBoundingClientRect().bottom-start);
        panel.scrollBy(0,start-panel.getBoundingClientRect().top-Math.max(0,space/2));
      });
      await capture("02b-charts");
      await action("insight.set",button("保存统计视图"));
      await section("today");
      await quick().waitFor();
      assert.equal(await quick().locator("[data-studio-goal]").count(),0);
      await quick().getByRole("button",{name:"统计",exact:true}).click();
      await actual("85%");
    });
    await step("keyboard-drilldown-and-negative-values",async()=>{
      await choose("统计指标","稿费");
      await actual("432");
      await actual("54");
      assert.equal(await dialog().getByLabel("周期目标").inputValue(),"");
      assert.equal(await bar("14").getAttribute("data-negative"),"true");
      await dialog().locator("[data-insight-timeline]").scrollIntoViewIfNeeded();
      await bar("14").focus();
      await page.keyboard.press("ArrowLeft");
      assert.equal(await bar("13").evaluate(n=>n===document.activeElement),true);
      await page.keyboard.press("ArrowRight");
      assert.equal(await bar("14").evaluate(n=>n===document.activeElement),true);
      await capture("03-negative");
      await page.keyboard.press("Enter");
      await scope().getByText(new RegExp(date+"-14")).waitFor();
      await cell("还款").waitFor();
      assert.equal(await cell("松林").count(),0);
      await button("返回").click();
      await actual("432");
    });
    await step("exact-group-with-similar-name-to-native-xlsx",async()=>{
      const group=dialog().locator("[data-insight-groups] button").filter({has:page.getByText("纸船",{exact:true})});
      await group.click();
      await scope().getByText(/作品 = 纸船/).waitFor();
      await cell("潮声").waitFor();
      assert.equal(await cell("纸船").count(),3);
      assert.equal(await cell("纸船续篇").count(),0);
      await button("导出表格").click();
      await dialog().getByText(/导出已筛选的记录 · 3$/).waitFor();
      await cell("潮声").scrollIntoViewIfNeeded();
      await capture("04-drill");
      const dest=join(directory,"paper-boat.xlsx");
      const pid=await fixtureBrowserPid(context.getBrowser());
      await button("Excel 工作簿").click();
      await menuDialog(pid,"save-export",directory,dest);
      const file=await waitUntil(()=>readFile(dest).catch(()=>false),"group workbook");
      const archive=await JSZip.loadAsync(file,{checkCRC32:true});
      const xml=await archive.file("xl/worksheets/sheet1.xml").async("string");
      assert.equal((xml.match(/>纸船</g) || []).length,3);
      assert.doesNotMatch(xml,/纸船续篇|夜航|沿河/);
      const totals=await archive.file("xl/worksheets/sheet2.xml").async("string");
      assert.match(totals,/<v>5500<\/v>/);assert.match(totals,/<v>192.5<\/v>/);
      await button("关闭导出").click();
      await button("移除统计范围").click();
      await cell("夜市").waitFor();
      await button("返回").click();
      await actual("432");
      assert.ok(queries.every(q=>!/日期|字数|纸船|稿费|作品/.test(decodeURIComponent(q))));
    });
    await step("goal-only-on-home-with-permission-after-reload",async()=>{
      await choose("统计指标","字数");
      await fill("周期目标","16000");
      await dialog().getByRole("checkbox",{name:/显示目标和进度/}).check();
      await actual("85%");
      const updated=await action("insight.set",button("保存统计视图"));
      assert.equal(updated.revision,app.revision);
      assert.equal(updated.insight.onHome,true);
      await context.reload();
      await open();
      await quick().getByText("85%",{exact:true}).waitFor();
      assert.doesNotMatch(await dialog().innerText(),/纸船|夜航|沿河/);
      await capture("05-home");
    });
    await step("edit-and-undo-refresh-goal",async()=>{
      const entries=()=>quick().getByRole("button",{name:"记录 · 8",exact:true});
      await entries().click();
      await dialog().getByRole("row").filter({has:page.getByRole("cell",{name:"松林",exact:true})})
        .getByRole("button",{name:"编辑记录",exact:true}).click();
      await fill("字数","3200");
      await action("entry.save",button("保存记录"));
      await button("撤销").waitFor();
      await button("返回").click();
      await quick().getByText("100%",{exact:true}).waitFor();
      await entries().click();
      await action("entry.undo",button("撤销"));
      await cell("800").waitFor();
      await button("返回").click();
      await quick().getByText("85%",{exact:true}).waitFor();
    });
    await step("narrow-chart-and-remove-home-preference",async()=>{
      await quick().locator("[data-studio-goal]").click();
      await actual("85%");
      const cdp=await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(()=>innerWidth===390);
        await capture("06-narrow");
        await checkTimeAxis(page,dialog,true);
        await bar("26").focus();
        await capture("07-narrow-chart");
        assert.ok(await bar("26").evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
      } finally { await cdp.send("Emulation.clearDeviceMetricsOverride");await cdp.detach(); }
      const reset=await action("insight.set",button("恢复默认"));
      assert.equal(reset.insight,undefined);
      await section("today");
      await waitUntil(async()=>(await api()).apps[0].insight===undefined,"cleared preference");
      await quick().waitFor();
      await quick().locator("[data-studio-goal]").waitFor({state:"detached"});
    });
  },
};
