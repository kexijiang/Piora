import assert from "node:assert/strict";
import { studioPage, narrowStudio } from "./studio.mjs";

const book="北岸 A-17/B";
const needle="a-17/B";
const title="北岸 A-17/B · 寄送登记";
const chapter="第七章 夜航";
const draft="不要覆盖这份新表单";
const privateTitle="校对员的笔记";

export const studioFind={
  id:"studio-find",
  scope:"Real Electron, local Studio search, tasks, records, source reader and SQLite",
  coverage:["keyboard search and focus return","restrict to linked material","open the right entry from a result and a task",
    "edit without changing task evidence","delete, refresh results, undo and reopen","archive boundaries"],
  limits:["isolated profile","no model","360 px by Chromium emulation"],
  async prepare({env}) {env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";},
  async run(context) {
    const {page,step,waitUntil}=context;
    const board=await studioPage(context);
    const {dialog,section,action,button,api,fill,capture}=board;
    const appTitle="寄送校样";
    const popup=()=>dialog().locator("[data-quick-find]");
    const box=()=>popup().getByRole("textbox",{name:"查找工作室"});
    async function searchSpacing(name) {
      await capture(name);
      const geometry=await box().evaluate(input=>{
        const label=input.closest("label");
        const icon=label.querySelector("svg");
        const bounds=icon.getBoundingClientRect();
        const area=input.getBoundingClientRect();
        const style=getComputedStyle(input);
        const start=area.left+parseFloat(style.borderLeftWidth)+parseFloat(style.paddingLeft);
        return {start,iconWidth:bounds.width,iconRight:bounds.right};
      });
      const {start,iconWidth,iconRight}=geometry;
      assert.ok(!iconWidth || iconRight+4<=start,"search icon overlaps input "+JSON.stringify(geometry));
    }
    const scope=()=>popup().getByLabel("查找范围");
    const archive=()=>popup().getByRole("checkbox",{name:"含归档应用"});
    const hit=kind=>popup().locator('[data-found="'+kind+'"] [data-find-hit]');
    const launch=()=>dialog().locator("[data-run-app]");
    const details=()=>dialog().locator("[data-record-id]");
    const get=name=>dialog().getByLabel(name,{exact:true});
    const open=async()=>{
      await dialog().locator("[data-studio-find]").click();
      await box().waitFor();
    };
    const close=async()=>{
      await page.keyboard.press("Escape");
      await popup().waitFor({state:"hidden"});
      await dialog().waitFor();
    };
    const searches=[];
    const requests=[];
    const outbound=[];
    page.on("request",request=>{
      const url=new URL(request.url());
      if (url.pathname.startsWith("/api/agent/") && request.method()==="POST") outbound.push(url.pathname);
      if (url.pathname!=="/api/studio") return;
      requests.push(url.href);
      if (request.method()==="POST" && request.postDataJSON().action==="find.preview")
        searches.push(request.postDataJSON());
    });
    const results=async(op)=>{
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith("/api/studio") && r.request().method()==="POST" &&
          r.request().postDataJSON().action==="find.preview"),op(),
      ]);
      const data=await response.json();
      assert.ok(response.ok(),data.error);
      const count=data.groups.reduce((n,g)=>n+g.hits.length,0);
      await waitUntil(async()=>await popup().locator("[data-find-hit]").count()===count,"the visible search results");
      return data.groups;
    };
    const find=async()=>{
      await box().fill(needle);
      return results(()=>box().press("Enter"));
    };
    let app,task,entry,source;
    await step("save-one-linked-and-one-private-document-and-run-a-ledger",async()=>{
      for (const [name,body] of [[privateTitle,"这里只记下 "+book+" 的私人备注。"],
        [appTitle,"送达地点在旧码头。\n🌅 "+book+" 的纸质校样已寄出。\n请先联系图书馆。"]]) {
        await section("library");
        await button("添加资料").click();
        await fill("资料名称",name);
        await fill("正文",body);
        source=await action("source.note",button("保存资料"));
        await button("编辑资料").waitFor();
      }
      await section("apps");
      await button("新建应用").click();
      await dialog().locator('[data-template="pen"]').click();
      await fill(/^应用名称/,title);
      await button("连接与用量").click();
      await dialog().getByRole("checkbox",{name:/寄送校样/}).check();
      app=await action("app.save",button("保存应用"));
      assert.deepEqual(app.binding.sources,[source.id]);
      await fill("作品",book);
      await fill("章节",chapter);
      await fill("字数","2400");
      await fill("千字单价","35");
      task=await action("run.start",launch());
      await dialog().locator('[data-run-state="completed"]').waitFor();
      const row=(await api("?view=entries&id="+app.id)).rows[0];
      entry=row.id;
      assert.equal(row.runId,task.id);
      await button("打开应用").click();
      await fill("作品",draft);
    });
    await step("search-with-keyboard-and-limit-to-one-app",async()=>{
      const bookInput=get("作品");
      await bookInput.press("Control+k");
      await box().waitFor();
      await box().fill("只打字，不查找");
      await close();
      assert.ok(await bookInput.evaluate(node=>node===document.activeElement));
      assert.equal(await bookInput.inputValue(),draft);
      assert.deepEqual(searches,[]);
      await bookInput.press("Control+k");
      const all=await find();
      assert.deepEqual(all.map(g=>g.count),[1,1,1,2]);
      assert.equal(all[1].hits[0].id,entry);
      assert.equal(all[2].hits[0].id,task.id);
      await capture("02-everywhere");
      const linked=await results(()=>scope().selectOption(app.id));
      assert.deepEqual(linked.map(g=>g.count),[1,1,1,1]);
      assert.equal(linked[3].hits[0].id,source.id);
      assert.doesNotMatch(JSON.stringify(linked),/校对员|私人备注|desktop-e2e-/);
      assert.deepEqual(await popup().locator("mark").allTextContents(),Array(4).fill("A-17/B"));
      await searchSpacing("03-scoped");
      await narrowStudio({...board,capture:searchSpacing},"04-small",360);
      await box().press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.ok(await hit("entry").evaluate(el=>el===document.activeElement));
      await page.keyboard.press("Enter");
      await details().waitFor();
      assert.equal(await details().getAttribute("data-record-id"),entry);
      assert.equal(await details().locator("mark").textContent(),"A-17/B");
      await capture("05-record");
    });
    await step("return-to-fresh-results-and-the-exact-source",async()=>{
      await results(()=>page.keyboard.press("Escape"));
      assert.equal(await box().inputValue(),needle);
      assert.equal(await scope().inputValue(),app.id);
      assert.ok(await hit("entry").evaluate(el=>el===document.activeElement));
      await hit("source").click();
      const mark=dialog().locator("pre mark");
      await mark.waitFor();
      assert.equal(await mark.textContent(),"A-17/B");
      assert.ok((await mark.evaluate(el=>el.previousSibling.textContent)).endsWith("🌅 北岸 "));
      await capture("06-location");
      await results(()=>button("返回").click());
      await close();
      assert.equal(await get("作品").inputValue(),draft);
    });
    await step("follow-a-task-receipt-and-correct-the-row-only",async()=>{
      await open();
      await find();
      await hit("run").click();
      await dialog().locator("[data-found-run] mark").waitFor();
      assert.equal(await dialog().locator("[data-found-run] mark").textContent(),"A-17/B");
      await capture("07-task");
      await button("查看本次记录").click();
      await details().waitFor();
      assert.equal(await details().getAttribute("data-record-id"),entry);
      await button("编辑记录").click();
      await fill("字数","2600");
      await action("entry.save",button("保存记录"));
      await details().getByText("91",{exact:true}).waitFor();
      await details().getByText(/记录有过变动/).waitFor();
      await capture("08-corrected");
      await button("查看原任务").click();
      await dialog().getByText(/预估稿费 84 元/).first().waitFor();
      const original=await api("?view=run&id="+task.id);
      assert.equal(original.inputs.字数,"2400");
      assert.match(original.attempts.at(-1).output,/预估稿费 84 元/);
    });
    await step("avoid-stale-snippets-after-removal-and-restore-the-same-row",async()=>{
      await open();
      await find();
      await hit("entry").click();
      await button("编辑记录").click();
      await button("删除记录").click();
      await action("entry.delete",button("确认"));
      await dialog().getByText(/这条记录已移除/).waitFor();
      const updated=await results(()=>button("返回").click());
      assert.equal(updated.find(g=>g.kind==="entry").count,0);
      assert.equal(await hit("entry").count(),0);
      await close();
      await button("查看本次记录").click();
      await dialog().getByText(/这条记录已移除/).waitFor();
      await capture("09-missing");
      await button("查看整张表").click();
      await action("entry.undo",button("撤销"));
      await button("查看记录详情").click();
      await details().getByText("91",{exact:true}).waitFor();
      assert.equal(await details().getAttribute("data-record-id"),entry);
      await button("查看整张表").click();
    });
    await step("archive-opt-in-and-request-boundaries",async()=>{
      await button("归档").click();
      await action("app.flag",button("确认"));
      await button("恢复应用").waitFor();
      await open();
      const active=await find();
      assert.deepEqual(active.map(g=>g.count),[0,0,0,2]);
      const all=await results(()=>archive().check());
      assert.deepEqual(all.map(g=>g.count),[1,1,1,2]);
      assert.equal(all[1].hits[0].archived,true);
      await capture("10-archive");
      await hit("entry").click();
      await details().waitFor();
      assert.equal(await button("编辑记录").count(),0);
      assert.ok(searches.length>=7);
      assert.ok(searches.every(data=>data.text===needle));
      assert.ok(requests.every(url=>!decodeURIComponent(url).includes(needle)));
      assert.equal((await api()).runs.length,1);
      assert.deepEqual(outbound,[]);
    });
  },
};
