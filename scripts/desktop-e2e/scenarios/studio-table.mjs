import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { fixtureBrowserPid,menuDialog } from "../browser-menu-dialog.mjs";
import { tableWorkbook } from "../../studio/document-fixtures.mjs";
import { studioPage } from "./studio.mjs";

export const studioTable = {
  id:"studio-table",
  scope:"Electron, workbook reader, application form and storage on an isolated desktop. No model.",
  coverage:["choose visible worksheet","correct a type before saving","import without calculating formulas",
    "board and form","deduplicate on reimport","filtered Excel export via native save dialog","clear a run only","preview and delete an archive"],
  limits:["synthetic Open XML workbook","no Excel automation","no secure erase or backup removal"],
  async run(context) {
    const { step }=context;
    const { dialog,button,fill,section,action,capture,api,open }=await studioPage(context);
    let app,run;
    const fixture={name:"审稿.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:await tableWorkbook()};
    const records=()=>api("?view=entries&id="+app.id);
    const column=i=>dialog().getByLabel("列类型 "+i,{exact:true});
    const sheet=()=>dialog().getByLabel("工作表",{exact:true});
    const cell=value=>dialog().getByRole("cell",{name:value,exact:true});
    async function choose() {
      await dialog().getByLabel("选择数据文件").setInputFiles(fixture);
      await sheet().waitFor();
      assert.deepEqual(await sheet().locator("option").allTextContents(),["说明","校对进度"]);
      await sheet().selectOption({label:"校对进度"});
      await dialog().getByText(/使用文件中的缓存值/).waitFor();
    }
    await step("read-visible-excel-data-only",async()=>{
      await button("从表格创建").click();
      await choose();
      await column(1).waitFor();
      for (const [i,type] of ["text","text","choice","date","number","text"].entries()) assert.equal(await column(i+1).inputValue(),type);
      assert.doesNotMatch(await dialog().innerText(),/PRIVATE_|旧稿|私人电话|12\*10/);
      assert.equal((await api()).apps.length,0);
      await capture("02-fields");
    });
    await step("review-field-errors-and-correct",async()=>{
      await column(2).selectOption("number");
      const bad=await action("table.preview",button("核对数据"));
      assert.equal(bad.invalid,2);
      assert.ok(await button(/创建并导入/).isDisabled());
      await column(2).selectOption("text");
      await column(6).selectOption("ignore");
      await fill("应用名称","校稿总表");
      assert.equal(await button(/创建并导入/).count(),0);
      const preview=await action("table.preview",button("核对数据"));
      assert.equal(preview.count,2);
      assert.equal(preview.invalid,0);
      assert.equal((await api()).apps.length,0);
      await cell("00013").waitFor();
      await capture("03-preview");
      app=await action("table.create",button("创建并导入 2 条"));
      assert.equal(app.spec.title,"校稿总表");
      assert.equal(app.spec.fields.length,5);
      assert.deepEqual(app.spec.steps.map(s=>s.kind),["record"]);
      await dialog().getByRole("region",{name:"应用记录表"}).waitFor();
      await cell("2026-11-18").waitFor();
      assert.equal((await records()).totals[0].sum,202);
      await capture("04-app");
    });
    await step("filter-and-save-excel",async()=>{
      const {directory,waitUntil}=context;
      const pid=await fixtureBrowserPid(context.getBrowser());
      const dest=join(directory,"filtered.xlsx");
      await fill("搜索记录和备注","澄江");
      await cell("00013").waitFor();
      await button("导出表格").click();
      await dialog().getByText(/导出已筛选的记录 · 1$/).waitFor();
      await capture("04a-filtered");
      await button("Excel 工作簿").click();
      await menuDialog(pid,"save-export",directory,dest);
      const file=await waitUntil(()=>readFile(dest).catch(()=>false),"Excel workbook");
      const zip=await JSZip.loadAsync(file,{checkCRC32:true});
      const xml=await zip.file("xl/worksheets/sheet1.xml").async("string");
      assert.match(xml,/澄江/);
      assert.match(xml,/>00013</);
      assert.match(xml,/<v>120<\/v>/);
      assert.doesNotMatch(xml,/00014|PRIVATE_|旧稿|私人电话|<f[\s>]/);
      assert.match(await zip.file("xl/worksheets/sheet2.xml").async("string"),/<v>120<\/v>/);
      await button("关闭导出").click();
      await fill("搜索记录和备注","");
      await dialog().getByRole("region",{name:"应用记录表"}).waitFor();
    });
    await step("board-locks-during-import-and-reimport-skips-duplicates",async()=>{
      await button("看板").click();
      await dialog().locator('[data-lane="待校"] [data-entry-card]').filter({hasText:"澄江"}).waitFor();
      await button("导入记录").click();
      await choose();
      const edit=button("编辑记录").first();
      assert.ok(await edit.isDisabled());
      assert.ok(await dialog().getByLabel(/^移动记录/).first().isDisabled());
      const repeated=await action("entry.preview",button("核对数据"));
      assert.equal(repeated.duplicates,2);
      assert.equal(repeated.count,0);
      assert.ok(await button("确认导入 0 条").isDisabled());
      await dialog().locator("[data-import-table]").getByRole("button",{name:"取消"}).click();
      assert.ok(await edit.isEnabled());
      await capture("05-board");
    });
    await step("new-entry-through-generated-form",async()=>{
      await button("运行").click();
      await fill("编号","00016");
      await fill("书稿","晚渡");
      await dialog().getByLabel("状态",{exact:true}).selectOption("待校");
      await fill("校对日期","2026-12-13");
      await fill("页数","78");
      run=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      assert.equal((await records()).totals[0].sum,280);
    });
    await step("clear-execution-without-losing-record",async()=>{
      await button("删除本次历史").click();
      await button("取消").click();
      assert.equal((await api()).runs[0].id,run.id);
      await button("删除本次历史").click();
      await action("run.remove",button("永久删除"));
      await dialog().getByText("暂无符合条件的任务").waitFor();
      const data=await records();
      assert.equal(data.count,3);
      assert.equal(data.rows.find(r=>r.values["书稿"]==="晚渡").runId,undefined);
      assert.equal((await api()).runs.length,0);
      await context.reload();
      await open();
      await section("apps");
      await button(/校稿总表/).first().click();
      await button("记录").click();
      await cell("晚渡").waitFor();
      assert.equal(await button("查看任务").count(),0);
    });
    await step("guarded-archive-removal",async()=>{
      await button("归档").click();
      const archived=await action("app.flag",button("确认"));
      assert.equal(archived.archived,true);
      // On the first archive the data revision and sharing epoch are both 1.
      // Both the active tab and removal review must survive view changes.
      assert.equal(archived.revision,archived.shareEpoch);
      await button("删除已归档应用").waitFor();
      const table=dialog().getByRole("region",{name:"应用记录表"});
      await button("版本").click();
      await dialog().locator('[data-saved-version="1"]').waitFor();
      assert.equal(await table.count(),0);
      await button("记录").click();
      await cell("晚渡").waitFor();
      assert.equal(await table.count(),1);
      await button("删除已归档应用").click();
      await dialog().locator("[data-studio-removal]").getByText("记录 · 3",{exact:true}).waitFor();
      await fill("输入应用全名确认","校稿");
      assert.equal(await table.count(),1);
      assert.equal(await dialog().locator("[data-studio-removal]").count(),1);
      assert.ok(await button("永久删除应用和数据").isDisabled());
      await fill("输入应用全名确认","校稿总表");
      assert.ok(await button("永久删除应用和数据").isEnabled());
      await capture("06-impact");
      await action("app.remove",button("永久删除应用和数据"));
      await button("新建应用").waitFor();
      assert.equal((await api()).apps.length,0);
      await context.reload();
      await open();
      const data=await api();
      assert.deepEqual([data.apps.length,data.runs.length,data.rules.length],[0,0,0]);
      assert.equal(await dialog().getByText("校稿总表").count(),0);
    });
  },
};
