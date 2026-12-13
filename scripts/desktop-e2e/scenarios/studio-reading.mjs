import assert from "node:assert/strict";
import { prepareManualComposer } from "../manual-composer.mjs";
import { studioProject } from "./studio-flow.mjs";
import { studioPage } from "./studio.mjs";

const ending="全书的校对截止日期是六月十七日。";
const task="请核对最后一段的交稿日期。";
let fixture;

export const studioReading={
  id:"studio-reading",
  scope:"Electron, local conversation storage, Studio and a long synthetic exchange",
  coverage:["automatic inline text after an interrupted response","full user and assistant text in Studio",
    "keyboard selection, edit and undo","save the entire answer to the library after consent","search the last line after restart"],
  limits:["one synthetic chat","no external providers","two injected HTTP failures and one mismatched text response"],
  async prepare(config) {
    const question="《灯塔来信》出版安排\n\n"+"请保留每一章的标题、脚注和校对人的批注。".repeat(720)+"\n\n"+task;
    const reply="# 六月的出版计划\n\n"+"校对前请检查目录、图注、页码和书名页的作者信息。\n\n".repeat(630)+ending;
    fixture=await studioProject(config,{question,reply});
  },
  async run(context) {
    const {step,waitUntil}=context;
    await prepareManualComposer(context.page);
    const board=await studioPage(context);
    const {dialog,button,capture,fill,action,api}=board;
    const page=board.page();
    const {id,question,reply}=fixture;
    const chat=page.locator('[data-chat-surface][data-session-id="'+id+'"]');
    const item=chat.locator("[data-chat-entry-id='10000002']").last();
    const turn=chat.locator("[data-studio-capture]");
    const counts={message:0,assistantText:0};
    const reads=url=>url.pathname.startsWith("/api/sessions/"+id+"/entries/") && url.pathname.endsWith("/payload");
    const generated=[];
    page.on("request",request=>{
      if(request.url().includes("/api/studio") && request.method()==="POST")
        generated.push(request.postDataJSON().action);
    });
    await page.route(reads,async route=>{
      const kind=new URL(route.request().url()).searchParams.get("kind");
      if(Object.hasOwn(counts,kind) && ++counts[kind]===1) {
        await route.fulfill({status:503,json:{error:"interrupted read"}});
        return;
      }
      if(kind==="assistantText" && counts.assistantText===2) {
        await route.fulfill({status:200,json:{texts:[{index:1,text:"另一则回复"}],hasTools:false}});
        return;
      }
      await route.continue();
    });
    const field=label=>dialog().getByRole("textbox",{name:label,exact:true});
    const q=field("你的提问"),a=field("回复示例");
    const check=async()=>{
      assert.equal(await q.inputValue(),question);
      assert.equal(await a.inputValue(),reply);
      assert.ok(await button("手动创建").isDisabled());
      assert.ok(await button("提取为应用").isDisabled());
      assert.ok(await button("存入资料库").isEnabled());
    };
    let saved;
    await step("retry-the-visible-answer-without-exposing-an-action-on-the-preview",async()=>{
      await dialog().locator("[data-studio-close]").click();
      const row=page.locator('[data-session-drag-id="'+id+'"]');
      const show=page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first();
      if(!await row.isVisible() && await show.isVisible()) await show.click();
      await row.click();
      await item.getByText("暂时无法读取完整回复。",{exact:true}).waitFor();
      assert.equal(await turn.count(),0);
      assert.deepEqual(counts,{message:0,assistantText:1});
      await context.screenshot("02-retry.png");
      const bad=page.waitForResponse(r=>reads(new URL(r.url())) && r.url().includes("assistantText") && r.status()===200);
      await item.getByRole("button",{name:"重试",exact:true}).click();
      assert.equal((await (await bad).json()).texts[0].text,"另一则回复");
      await item.getByText("暂时无法读取完整回复。",{exact:true}).waitFor();
      assert.equal(await turn.count(),0);
      assert.equal(await item.getByText("另一则回复").count(),0);
      assert.deepEqual(counts,{message:0,assistantText:2});
      const loaded=page.waitForResponse(r=>reads(new URL(r.url())) && r.url().includes("assistantText") && r.status()===200);
      await item.getByRole("button",{name:"重试",exact:true}).click();
      const wire=await (await loaded).json();
      assert.deepEqual(wire,{texts:[{index:1,text:reply}],hasTools:false});
      await item.getByRole("heading",{name:"六月的出版计划",exact:true}).waitFor();
      await item.getByText(ending,{exact:true}).waitFor();
      await item.getByText(ending,{exact:true}).scrollIntoViewIfNeeded();
      assert.equal(await item.getByText(ending,{exact:true}).count(),1);
      assert.equal(await item.getByRole("button",{name:"查看完整内容",exact:true}).count(),0);
      await item.getByText(ending,{exact:true}).hover();
      await context.screenshot("03-inline.png");
    });
    await step("never-capture-a-partial-question-when-loading-fails",async()=>{
      await turn.click();
      await chat.getByText("未能读取完整问答，请重试。",{exact:true}).waitFor();
      assert.equal(await dialog().count(),0);
      await turn.click();
      await q.waitFor();
      await check();
      assert.deepEqual(counts,{message:2,assistantText:3});
      await fill("名称","六月校对计划");
      await capture("04-complete");
    });
    await step("keep-only-the-keyboard-selection-and-restore-both-originals",async()=>{
      async function selectEnd(box,end) {
        await box.focus();
        await box.press("Control+End");
        await box.press("Shift+Home");
        await button(/只保留选中内容/).click();
        assert.equal(await box.inputValue(),end);
      }
      await selectEnd(q,task);
      assert.ok(await button("手动创建").isEnabled());
      await selectEnd(a,ending);
      assert.ok(await button("提取为应用").isEnabled());
      await capture("05-selection");
      await a.fill("临时修订");
      for (const label of ["你的提问","回复示例"]) {
        const row=dialog().locator('[data-turn-field="'+label+'"]');
        await row.getByRole("button",{name:"恢复原文",exact:true}).click();
        await row.getByRole("button",{name:"确认",exact:true}).click();
      }
      await check();
      assert.deepEqual(generated,[]);
    });
    await step("save-exactly-the-two-confirmed-texts-from-the-current-turn",async()=>{
      await button("存入资料库").click();
      const body=question+"\n\n"+reply;
      assert.equal(await dialog().getByLabel("正文").inputValue(),body);
      assert.ok(await button("保存资料").isDisabled());
      await dialog().getByRole("checkbox",{name:/已核对这段问答/}).check();
      saved=await action("source.note",button("保存资料"));
      assert.equal(saved.sessionId,id);
      const source=await api("?view=source&id="+saved.id);
      assert.equal(source.body,body);
      assert.doesNotMatch(source.body,/PRIVATE_METADATA/);
      assert.deepEqual(generated,["source.note"]);
      await dialog().getByRole("heading",{name:"六月校对计划",exact:true}).waitFor();
      await page.unroute(reads);
    });
    await step("find-the-original-last-line-after-restarting",async()=>{
      await board.restart();
      await board.open();
      await board.section("library");
      await fill("输入关键词查找原文","六月十七日");
      const hits=await action("source.search",button("检索"));
      assert.equal(hits[0].sourceId,saved.id);
      assert.ok(hits[0].text.endsWith(ending));
      await button("定位原文").first().click();
      const mark=dialog().locator("pre mark");
      await mark.waitFor();
      await waitUntil(async()=>(await mark.textContent()).endsWith(ending),"the final line of the original");
      await dialog().locator("main").hover();
      await board.page().mouse.wheel(0,5000);
      await waitUntil(async()=>mark.evaluate(el=>{
        const text=el.firstChild;
        const range=document.createRange();
        range.setStart(text,text.length-3);
        range.setEnd(text,text.length);
        const rect=range.getBoundingClientRect();
        const main=el.closest("main").getBoundingClientRect();
        return rect.top>=main.top && rect.bottom<=main.bottom;
      }),"the end of the passage is visible");
      await capture("06-found");
    });
  },
};
