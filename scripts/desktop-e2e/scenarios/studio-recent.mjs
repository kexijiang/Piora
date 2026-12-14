import assert from "node:assert/strict";
import { narrowStudio,studioPage } from "./studio.mjs";
import { studioProvider } from "../studio-provider.mjs";
import { studioProject } from "./studio-flow.mjs";

let provider;
const title="校样摘要";
const scope={fields:["篇名"],note:false,limit:1};
const current=JSON.stringify([{篇名:"北岸新章"}]);
const spec={
  title,description:"只取最近一篇的篇名，用于校样小结。",icon:"book",
  fields:["篇名","校对人","旧版登记号"].map(name=>({kind:"text",name})),
  steps:[{kind:"text",title:"整理篇名",text:"{{ @rows }}"},
    {kind:"prompt",title:"写小结",text:"根据校样登记写一句小结 {{@1}}"}],
};

export const studioRecent={
  id:"studio-recent",mode:"loopback-model",
  scope:"Isolated development desktop. Two saved records and a real SDK request to a scripted loopback model.",
  coverage:["no grants from portable templates","never read on opening","stale field review",
    "disabled, selected column and clear","narrow preview","shared phone warning","compare actual model inputs to preview"],
  limits:["synthetic content","no live phone link or external model"],
  async prepare(context) {
    const {project}=await studioProject(context);
    provider=await studioProvider(context,project);
  },
  async run(context) {
    const {step,page,waitUntil}=context;
    const board=await studioPage(context);
    const {dialog,section,button,capture,fill,action,api}=board;
    const save=()=>action("app.save",dialog().locator("[data-save-app]"));
    const recent=()=>dialog().locator("[data-recent-editor]");
    const check=name=>recent().getByRole("checkbox",{name,exact:typeof name==="string"});
    const status=()=>dialog().locator("[data-recent-scope]").first();
    const preview=()=>dialog().locator("[data-recent-data]");
    const reads=[];
    page.on("request",req=>{
      if(req.url().includes("/api/studio?view=recent&")) reads.push(req.url());
    });
    const launch=async(expected,index)=>{
      const run=await action("run.start",dialog().locator("[data-run-app]"));
      await waitUntil(async()=>{
        assert.deepEqual(provider.failures,[]);
        return dialog().locator('[data-run-state="completed"]').isVisible();
      },"local model run");
      const detail=await api("?view=run&id="+run.id);
      assert.equal(detail.attempts[0].output,expected);
      assert.equal(detail.attempts[1].output,expected==="[]" ? "没有可供摘录的记录。":"本次校样为《北岸新章》。");
      const calls=provider.calls.filter(r=>r.kind==="recent");
      assert.equal(calls.length,index);
      assert.equal(calls.at(-1).recent,expected);
      assert.deepEqual(provider.failures,[]);
    };
    const appPage=async()=>{
      await section("apps");
      await button(/校样摘要/).first().click();
      await dialog().locator("[data-run-app]").waitFor();
    };
    let original,edited;
    await step("ignore-permissions-in-import",async()=>{
      await section("apps");
      const untrusted={...scope,note:true,limit:20,fields:["旧版登记号"]};
      await dialog().locator('input[type="file"]').setInputFiles({
        name:"summarize.piora.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify({format:"piora.app",version:3,spec:{...spec,recent:untrusted},binding:{recent:untrusted}})),
      });
      await dialog().locator('[data-page="editor"]').waitFor();
      await status().waitFor();
      assert.match(await status().textContent(),/最近记录已关闭/);
      original=await save();
      assert.equal(original.binding.recent,undefined);
      assert.deepEqual(original.spec.fields.map(f=>f.name),["篇名","校对人","旧版登记号"]);
      await button("记录").click();
      for (const name of ["前日旧稿","北岸新章"]) {
        await button("添加记录").click();
        await fill("篇名",name);
        await fill("校对人","蒋编辑");
        await fill("旧版登记号","旧版编号016");
        await fill("记录备注","个人待核对事项");
        await action("entry.save",button("保存记录"));
        await dialog().getByRole("cell",{name,exact:true}).waitFor();
      }
      await button("运行").click();
      await dialog().locator("[data-run-app]").waitFor();
      assert.equal(await button("预览将引用的记录").count(),0);
      assert.equal(reads.length,0);
      await capture("02-disabled");
      await launch("[]",1);
    });
    await step("review-and-remove-a-stale-column",async()=>{
      await appPage();
      await button("编辑应用").click();
      await button("选择引用列").click();
      await check("旧版登记号").check();
      await check("篇名").check();
      await button("表单").click();
      await button("移除 旧版登记号").click();
      await button("连接与用量").click();
      await button("移除失效选择").waitFor();
      await capture("03-stale");
      await button("移除失效选择").click();
      assert.equal(await check("旧版登记号").count(),0);
      assert.ok(await check("篇名").isChecked());
      assert.equal(await check("校对人").isChecked(),false);
      assert.equal(await check(/附上记录备注/).isChecked(),false);
      await recent().getByLabel("最多读取条数").selectOption("1");
      await capture("04-scope");
      await narrowStudio(board,"05-narrow",360);
      await button(/^对比草稿/).click();
      const diff=dialog().locator('[data-version-change="connection"]');
      await diff.waitFor();
      assert.match(await diff.innerText(),/引用列/);
      assert.match(await diff.innerText(),/篇名/);
      await capture("06-compare");
      edited=await save();
      assert.equal(edited.revision,2);
      assert.deepEqual(edited.binding.recent,scope);
      assert.equal(edited.spec.fields.length,2);
      const records=await api("?view=entries&id="+original.id);
      assert.equal(records.rows[0].values.旧版登记号,"旧版编号016");
    });
    await step("read-only-on-click-and-check-exact-payload",async()=>{
      await button("预览将引用的记录").waitFor();
      assert.equal(reads.length,0);
      await button("预览将引用的记录").click();
      await preview().waitFor();
      assert.equal(reads.length,1);
      assert.equal(await preview().textContent(),current);
      await capture("07-preview");
      await button("收起预览").click();
      assert.equal(await preview().count(),0);
      await button("预览将引用的记录").click();
      await preview().waitFor();
      assert.equal(await preview().textContent(),current);
      assert.equal(reads.length,2);
      assert.ok(reads.every(url=>!decodeURIComponent(url).includes("篇名")));
      await launch(current,2);
      await capture("08-model");
    });
    await step("phone-warning-without-starting-a-connection",async()=>{
      await section("phone");
      await dialog().getByRole("checkbox",{name:/校样摘要/}).check();
      await dialog().getByText(/这些应用的最终结果/).waitFor();
      assert.match(await status().innerText(),/仅引用列.*篇名/);
      assert.equal(await dialog().locator("[data-phone-pin]").count(),0);
      await capture("09-warning");
    });
    await step("disable-the-read-and-run-again",async()=>{
      await appPage();
      await button("编辑应用").click();
      await button("选择引用列").click();
      await button("关闭读取").click();
      assert.equal(await check("篇名").isChecked(),false);
      const third=await save();
      assert.equal(third.revision,3);
      assert.equal(third.binding.recent,undefined);
      await dialog().locator("[data-run-app]").waitFor();
      await launch("[]",3);
      assert.equal(reads.length,2);
      await capture("10-off");
    });
  },
};
