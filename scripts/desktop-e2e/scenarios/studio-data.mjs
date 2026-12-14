import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage } from "./studio.mjs";

export const studioData = {
  id:"studio-data",
  scope:"Real Electron Studio, local branching, table and board, isolated test data",
  coverage:["edit and preview conditions","review and direct paths","move via drag and keyboard","filter without losing focus","CSV column mapping, import, reload and undo"],
  limits:["system file chooser for import (Playwright selects local synthetic files)","model usage","real phone","packaged app"],
  async run(context) {
    const {step,directory,page} = context;
    const {dialog,button,action,api,capture,fill,open,section} = await studioPage(context);
    const state = value=>dialog().locator('[data-run-state="'+value+'"]').waitFor();
    const lane = name=>dialog().locator('[data-lane="'+name+'"]');
    const card = (name,title)=>lane(name).locator("[data-entry-card]").filter({hasText:title});
    const records = ()=>api("?view=entries&id="+app.id);
    const cell = value=>dialog().getByRole("cell",{name:value,exact:true});
    let app;
    await step("edit-and-preview-condition",async()=>{
      await button("全部模板").click();
      await dialog().locator('[data-template="branch"]').click();
      await button(/^步骤 · 4/).click();
      const enabled = dialog().getByRole("checkbox",{name:"满足条件时才执行"});
      assert.equal(await enabled.isChecked(),true);
      await enabled.uncheck();
      await enabled.check();
      await dialog().getByRole("combobox",{name:"判断依据",exact:true}).selectOption("处理意见");
      await dialog().getByRole("combobox",{name:"比较值",exact:true}).selectOption("通过");
      await dialog().getByLabel("处理意见",{exact:true}).selectOption("退修");
      await dialog().locator('[data-condition="run"]').getByText(/仅当 处理意见 等于 退修/).waitFor();
      await capture("02-conditions");
      app=await action("app.save",dialog().locator("[data-save-app]"));
      assert.deepEqual(app.spec.steps[0].when,{slot:"处理意见",op:"eq",value:"通过"});
    });
    await step("two-paths-no-duplicate-record",async()=>{
      await fill("稿件","月下渡口");
      await dialog().locator('[data-condition="skip"]').getByText(/仅当 处理意见 等于 退修/).waitFor();
      const first=await action("run.start",dialog().locator("[data-run-app]"));
      await state("completed");
      assert.deepEqual((await api("?view=run&id="+first.id)).attempts.map(a=>a.state),["done","skipped","done","done"]);
      await dialog().locator('[data-attempt-state="skipped"] summary').click();
      await dialog().getByText("条件未满足，此步未执行。").waitFor();
      await capture("03-accepted");
      await button("打开应用").click();
      await fill("稿件","松林回响");
      await dialog().getByLabel("处理意见",{exact:true}).selectOption("退修");
      const second=await action("run.start",dialog().locator("[data-run-app]"));
      await state("waiting");
      await fill("你的答复","第二章需要补充时间线");
      await action("run.control",button("提交并继续"));
      await state("completed");
      const result=await api("?view=run&id="+second.id);
      assert.deepEqual(result.attempts.map(a=>a.state),["skipped","done","done","done"]);
      assert.equal(result.attempts[2].output,"第二章需要补充时间线");
      assert.equal((await records()).count,2);
      await button("查看整张表").click();
      await cell("月下渡口").waitFor();
    });
    await step("search-filter-no-focus-loss",async()=>{
      const input=dialog().getByPlaceholder("搜索记录和备注");
      await input.focus();
      for (const letter of "月下渡口") {
        await page.keyboard.insertText(letter);
        await cell("月下渡口").waitFor();
        await cell("松林回响").waitFor({state:"hidden"});
        assert.equal(await input.evaluate(el=>el===document.activeElement),true);
      }
      assert.equal(await input.inputValue(),"月下渡口");
      await button("清空筛选").click();
      await cell("松林回响").waitFor();
      await dialog().getByLabel("筛选 · 处理意见").selectOption("退修");
      await cell("月下渡口").waitFor({state:"hidden"});
      await cell("松林回响").waitFor();
      await button("清空筛选").click();
    });
    await step("board-drag-select-and-undo",async()=>{
      await button("看板").click();
      await card("通过","月下渡口").waitFor();
      await card("退修","松林回响").dragTo(lane("通过"));
      await card("通过","松林回响").waitFor({timeout:6000});
      assert.equal((await records()).groups[0].count,2);
      await action("entry.undo",button("撤销"));
      await card("退修","松林回响").waitFor();
      const move=card("退修","松林回响").getByRole("combobox");
      await move.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Home");
      await page.keyboard.press("Enter");
      await card("通过","松林回响").waitFor({timeout:6000});
      await action("entry.undo",button("撤销"));
      await card("退修","松林回响").waitFor();
      await capture("04-board");
    });
    await step("csv-validate-map-and-import",async()=>{
      await button("导入记录").click();
      const file=join(directory,"import.csv");
      await writeFile(file,'\uFEFF作品标题,处理意见,记录备注\r\n"月下渡口",通过,稿件已通过，可以定稿。\r\n"滞留的雨",退修,"补足动机, 时间线"\r\n海上来信,通过,已收\r\n');
      const panel=dialog().locator("[data-import-table]");
      await panel.locator('input[type="file"]').setInputFiles(file);
      const bad=await action("entry.preview",button("核对数据"));
      assert.equal(bad.invalid,3);
      assert.equal((await records()).count,2);
      await panel.locator("summary").click();
      await panel.getByRole("combobox",{name:/^稿件/}).selectOption("0");
      const valid=await action("entry.preview",button("核对数据"));
      assert.equal(valid.invalid,0);
      assert.equal(valid.duplicates,1);
      await capture("05-import");
      await action("entry.import",button("确认导入 2 条"));
      await card("退修","滞留的雨").waitFor();
      assert.equal((await records()).count,4);
      await capture("06-imported");
    });
    await step("undo-after-reload-and-delete-restore",async()=>{
      await context.reload();
      await open();
      await section("apps");
      await button(/稿件复核/).first().click();
      await button("记录").click();
      await cell("海上来信").waitFor();
      await button("撤销导入").click();
      await action("entry.undo",button("确认"));
      await cell("海上来信").waitFor({state:"hidden"});
      assert.equal((await records()).count,2);
      await dialog().getByRole("row").filter({hasText:"松林回响"}).getByRole("button",{name:"编辑记录"}).click();
      await button("删除记录").click();
      await action("entry.delete",button("确认"));
      await cell("松林回响").waitFor({state:"hidden"});
      await action("entry.undo",button("撤销"));
      await cell("松林回响").waitFor();
      const final=await records();
      assert.equal(final.count,2);
      assert.ok(final.rows.every(row=>row.runId));
      await writeFile(join(directory,"verified-records.json"),JSON.stringify(final,null,2));
      await capture("07-originals");
    });
  },
};
