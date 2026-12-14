import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { fixtureBrowserPid,menuDialog } from "../browser-menu-dialog.mjs";
import { narrowStudio,studioPage } from "./studio.mjs";

export const studioRecap={
  id:"studio-recap",
  scope:"Read-only daily and weekly recap in Electron with isolated workspace and native Save dialog",
  coverage:["task and record drill-down","same day and week","draft separation","explicit name disclosure",
    "exact Markdown export","narrow view","archive and reload"],
  limits:["Windows Save dialog","notes kept only in this visit","no model","no packaged application"],
  async run(context) {
    const {step,page,directory,waitUntil}=context;
    const board=await studioPage(context);
    const {dialog,button,make,action,api,fill,section,capture,open}=board;
    const output=()=>dialog().locator("[data-recap-output]");
    const range=()=>dialog().locator("[data-recap-period]");
    const heading="写作台账";
    const hidden="PRIVATE_DRAFT";
    const progress="第五章初校完毕\n把疑问整理成清单";
    const next="周三确认出版时间";
    const summary=()=>dialog().locator("[data-recap-app]");
    const recap=()=>button("工作小结").click();
    const period=span=>dialog().getByRole("button",{name:span,exact:true});
    const filtered=()=>dialog().getByLabel("小结应用范围");
    const count=key=>dialog().locator('[data-recap-count="'+key+'"] strong').innerText();
    const incoming=[];
    const changed=[];
    const urls=[];
    let app,run,row,today;
    await step("run-before-report",async()=>{
      await button("全部模板").click();
      app=await make("pen");
      assert.equal(app.spec.title,heading);
      await fill("作品",hidden);
      await fill("章节","第 5 章");
      await fill("字数","2400");
      await fill("千字单价","35");
      run=await action("run.start",dialog().locator("[data-run-app]"));
      await dialog().locator('[data-run-state="completed"]').waitFor();
      row=(await api("?view=entries&id="+app.id)).rows[0];
      assert.equal(row.runId,run.id);
      today=(await api()).today.date;
      page.on("response",response=>{
        if (new URL(response.url()).searchParams.get("view")==="recap") incoming.push(response);
      });
      page.on("request",request=>{
        const url=new URL(request.url());
        urls.push(url.href);
        if (request.method()==="POST" && (url.pathname==="/api/studio" || url.pathname.startsWith("/api/agent/"))) {
          const action=request.postDataJSON()?.action;
          if (action!=="view.filter") changed.push(action ?? url.pathname);
        }
      });
      await section("today");
      await recap();
      await summary().waitFor();
      assert.equal(await count("completed"),"1");
      assert.equal(await count("entries"),"1");
      assert.equal(await dialog().locator("[data-recap-day]").count(),7);
      assert.ok(!(await dialog().innerText()).includes(hidden));
      await capture("02-week");
      await narrowStudio(board,"03-small",360);
    });
    await step("open-source-and-return",async()=>{
      await summary().click();
      const item=id=>dialog().locator('[data-recap-item="'+id+'"]');
      await item(run.id).click();
      await dialog().locator('[data-run-state="completed"]').waitFor();
      assert.ok((await dialog().textContent()).includes(hidden));
      await button("返回").click();
      await item(run.id).waitFor();
      assert.equal(await filtered().inputValue(),app.id);
      await dialog().locator('[data-recap-bucket="entries"]').click();
      await item(row.id).waitFor();
      assert.equal(await item(run.id).count(),0);
      await capture("04-items");
      await item(row.id).click();
      await dialog().locator('[data-record-id="'+row.id+'"]').getByText(hidden,{exact:true}).first().waitFor();
      await button("返回").click();
      await item(row.id).waitFor();
      await dialog().locator('[data-recap-day="'+today+'"]').click();
      await range().getByRole("heading",{name:today,exact:true}).waitFor();
      assert.equal(await dialog().locator("[data-recap-day]").count(),0);
      await button("前一天").click();
      await dialog().getByText("这里没有匹配的项目",{exact:true}).waitFor();
      await button("回到今天").click();
      await item(run.id).waitFor();
      await capture("05-day");
      await period("按周").click();
      await dialog().locator("[data-recap-day]").first().waitFor();
      await button("全部应用").click();
      await summary().waitFor();
    });
    await step("write-and-choose-disclosure",async()=>{
      await button("整理小结").click();
      await output().waitFor();
      await fill("本期进展",progress);
      await fill("下一步",next);
      const prepared=await output().textContent();
      assert.match(prepared,/工作周报/);
      assert.match(prepared,/- 第五章初校完毕\n- 把疑问整理成清单/);
      assert.ok(prepared.includes(next));
      assert.ok(!prepared.includes(heading));
      await capture("06-notes");
      await filtered().selectOption(app.id);
      await range().getByText(heading,{exact:true}).waitFor();
      assert.equal(await dialog().getByLabel("本期进展").inputValue(),"");
      await fill("本期进展","应用专用备注");
      await filtered().selectOption("");
      await output().filter({hasText:next}).waitFor();
      assert.equal(await output().textContent(),prepared);
      await dialog().getByRole("checkbox",{name:"附上应用名称和分项统计"}).check();
      const preview=await output().textContent();
      assert.match(preview,/写作台账/);
      assert.match(preview,/已完成 1/);
      assert.match(preview,/新增记录 1/);
      for (const privateText of [app.id,run.id,row.id,hidden,"应用专用备注","千字单价"]) {
        assert.ok(!preview.includes(privateText));
      }
      await output().focus();
      assert.ok(await output().evaluate(node=>node===document.activeElement));
      const position=()=>output().evaluate(node=>({
        top:node.scrollTop,remaining:node.scrollHeight-node.clientHeight-node.scrollTop,
        focused:node===document.activeElement,
      }));
      assert.ok((await position()).remaining>2);
      for (let i=0;i<3;i++) {
        await page.keyboard.press("End");
        await waitUntil(async()=> (await position()).remaining<=2,"keyboard reaches end of preview");
        await page.keyboard.press("Home");
        await waitUntil(async()=> (await position()).top<=2,"keyboard reaches top of preview");
        assert.ok((await position()).focused);
      }
      await capture("07-export");
      await narrowStudio(board,"08-small",360);
      const pid=await fixtureBrowserPid(context.getBrowser());
      const dest=join(directory,"recap.md");
      await button("下载 Markdown").click();
      await menuDialog(pid,"save-export",directory,dest);
      const content=await waitUntil(()=>readFile(dest,"utf8").catch(()=>false),"exact Markdown recap");
      assert.equal(content,preview);
      await button("查看明细").click();
      await summary().waitFor();
      assert.deepEqual(changed,[]);
      assert.ok(incoming.length>=6);
      for (const response of incoming) {
        if ((await response.finished())!==null) continue;
        const data=await response.text();
        assert.doesNotMatch(data,/PRIVATE_DRAFT|千字单价|第五章初校|周三确认/);
      }
      assert.doesNotMatch(decodeURIComponent(urls.join(" ")),/PRIVATE_DRAFT|第五章初校|周三确认/);
    });
    await step("archive-opt-in-and-fresh-visit",async()=>{
      await section("apps");
      await button(/写作台账/).first().click();
      await button("归档").click();
      await action("app.flag",button("确认"));
      await button("恢复应用").waitFor();
      await context.reload();
      await open();
      await recap();
      await dialog().getByText("这段时间还没有任务或新增记录",{exact:true}).waitFor();
      assert.equal(await count("completed"),"0");
      await dialog().getByRole("checkbox",{name:"包含已归档"}).check();
      await summary().waitFor();
      assert.match(await summary().textContent(),/已归档/);
      assert.equal(await count("completed"),"1");
      await capture("09-archived");
      await button("整理小结").click();
      await output().waitFor();
      assert.doesNotMatch(await output().textContent(),/写作台账|周三确认|应用专用/);
    });
  },
};
