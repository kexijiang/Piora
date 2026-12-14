import assert from "node:assert/strict";
import { studioPage } from "./studio.mjs";

export const studioHandoff = {
  id:"studio-handoff",
  scope:"Isolated Electron. Local apps and real requests. The first run response is dropped after admission.",
  coverage:["separate ordinary and handoff drafts", "no automatic launch", "lost receipt and no duplicate",
    "review question and answer", "two-way links", "private search terms", "archive-safe input retention"],
  limits:["synthetic data","no external model","no phone","no release package"],
  async run(context) {
    const { step,page,waitUntil }=context;
    const { dialog,section,button,fill,make,action,open,api,capture }=await studioPage(context);
    const field = key=>dialog().getByLabel(key,{exact:true});
    const row = id=>dialog().locator('[data-studio-run="'+id+'"]');
    const form = ()=>dialog().locator("[data-run-app]");
    const state = name=>dialog().locator('[data-run-state="'+name+'"]');
    const receipt = id=>api("?view=run&id="+id);
    const savedDraft="还没写完的日记，不能被覆盖";
    const destination="今天的进展";
    const revised="《候鸟归期》校对完成，检查验收记录";
    const q="搜索任务标题、输入或结果";
    let target,source,child;
    await step("make-two-apps-and-keep-a-draft",async()=>{
      await button("全部模板").click();
      target=await make("list");
      await fill(destination,savedDraft);
      await section("apps");
      await button("新建应用").click();
      await make("pen");
      await fill("作品","候鸟归期");
      await fill("章节","第十一章 风筝");
      await fill("字数","2400");
      await fill("千字单价","35");
      source=await action("run.start",form());
      await state("completed").waitFor();
      await capture("02-source");
    });
    await step("review-before-copying-into-app",async()=>{
      await button("交给应用").click();
      await field("目标应用").selectOption(target.id);
      await field("填入参数").selectOption(destination);
      assert.match(await field("将要填入的文字").inputValue(),/候鸟归期.*风筝/);
      await fill("将要填入的文字",revised);
      await capture("03-handoff");
      await button("填入表单").click();
      await form().waitFor();
      assert.equal(await field(destination).inputValue(),revised);
      assert.equal((await api()).runs.length,1);
      assert.equal((await api("?view=entries&id="+target.id)).count,0);
      await button("返回").click();
      assert.equal(await field("将要填入的文字").inputValue(),revised);
      await button("填入表单").click();
      await fill("遇到的问题","第三章仍需确认");
      await capture("04-confirm-form");
    });
    await step("lost-response-reloads-without-duplicate",async()=>{
      // One-shot fault injection only in this disposable page. Leave the request,
      // Electron session headers and server admission untouched. Discard its reply.
      await page.evaluate(()=>{
        const original=window.fetch;
        window.fetch=async function(input,options) {
          const target=input==="/api/studio" && options?.method==="POST" &&
            typeof options.body==="string" && JSON.parse(options.body).action==="run.start";
          if (target) window.fetch=original;
          const response=await original.call(window,input,options);
          if (target && response.ok) {
            await response.arrayBuffer();
            throw new TypeError("Fixture dropped receipt after admission");
          }
          return response;
        };
      });
      await form().click();
      await dialog().getByText("Fixture dropped receipt after admission",{exact:true}).waitFor();
      await dialog().getByText(/尚未收到提交回执/).waitFor();
      child=(await api()).runs.find(r=>r.appId===target.id);
      assert.ok(child);
      assert.equal((await api()).runs.length,2);
      await context.reload();
      await open();
      await section("apps");
      await button(/每日复盘/).click();
      await dialog().getByText(/尚未收到提交回执/).waitFor();
      assert.equal(await field(destination).inputValue(),revised);
      const recovered=await action("run.start",form());
      assert.equal(recovered.id,child.id);
      await state("waiting").waitFor();
      assert.equal((await api()).runs.length,2);
      const details=await receipt(child.id);
      assert.equal(details.parent.id,source.id);
      assert.equal(details.parent.verbatim,false);
      assert.equal(details.parent.field,destination);
      await fill("你的答复","把时间线交给编辑核对");
      await action("run.control",button("提交并继续"));
      await state("completed").waitFor();
      await capture("05-receipt");
      await dialog().locator('[data-attempt-state="done"] summary').first().click();
      await dialog().getByText("确认时的问题",{exact:true}).waitFor();
      assert.match(await dialog().locator("details[open]").last().innerText(),/第三章仍需确认/);
      assert.equal((await api("?view=entries&id="+target.id)).count,1);
    });
    await step("return-to-related-work-with-ordinary-draft-intact",async()=>{
      const linked=()=>dialog().locator("[data-related-tasks]");
      await linked().getByRole("button",{name:/写作台账/}).click();
      await linked().getByRole("button",{name:/每日复盘/}).waitFor();
      assert.match(await linked().innerText(),/经过编辑/);
      await linked().getByRole("button",{name:/每日复盘/}).click();
      await button("打开应用").click();
      assert.equal(await field(destination).inputValue(),savedDraft);
      assert.equal(await field("遇到的问题").inputValue(),"");
    });
    await step("history-search-and-lineage-removal",async()=>{
      const queries=[];
      const record=req=>{if(req.url().includes("/api/studio"))queries.push([req.url(),req.method(),req.postData() || ""]);};
      page.on("request",record);
      try {
        await section("tasks");
        await row(source.id).waitFor();
        await row(child.id).waitFor();
        const phrase="第三章仍需确认";
        const [filtered]=await Promise.all([
          page.waitForResponse(response=>{
            const request=response.request();
            if(!response.url().endsWith("/api/studio") || request.method()!=="POST") return false;
            const body=request.postDataJSON();
            if(body?.action!=="view.filter") return false;
            const params=new URLSearchParams(body.params);
            return params.get("view")==="runs" && params.get("q")===phrase;
          }),
          fill(q,phrase),
        ]);
        assert.ok(filtered.ok());
        assert.deepEqual((await filtered.json()).map(run=>run.id),[child.id]);
        await waitUntil(async()=>await row(child.id).isVisible() && await row(source.id).count()===0,"search child only");
        assert.ok(queries.some(([,method,data])=>method==="POST" && data.includes("view.filter")));
        assert.ok(!queries.some(([url])=>decodeURIComponent(url).includes("第三章")));
        await field("任务来源").selectOption("mobile");
        await dialog().getByText("暂无符合条件的任务").waitFor();
        await field("任务来源").selectOption("manual");
        await row(child.id).waitFor();
        await capture("06-search");
        await row(child.id).click();
        await state("completed").waitFor();
        await button("返回").click();
        assert.equal(await field(q).inputValue(),"第三章仍需确认");
        await fill(q,"");
        await row(source.id).click();
        await button("删除本次历史").click();
        await action("run.remove",button("永久删除"));
        await row(child.id).click();
        await state("completed").waitFor();
        assert.equal(await dialog().locator("[data-related-tasks]").count(),0);
        const data=await receipt(child.id);
        assert.equal(data.parent,undefined);
        assert.equal(data.inputs[destination],revised);
      } finally {page.off("request",record);}
    });
  },
};
