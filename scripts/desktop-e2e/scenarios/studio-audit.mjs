import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { studioProject } from "./studio-flow.mjs";
import { narrowStudio,studioPage } from "./studio.mjs";

const hash=text=>createHash("sha256").update(text).digest("hex");
const original="初版 · 需要改动";
const revision="终版 · PASS · 等候发布";
let fixture;
export const studioAudit={
  id:"studio-audit",
  scope:"Isolated Electron, a temporary granted project and a library copy of the same file.",
  coverage:["file mismatch","no implicit reads","on-demand review","stale library copy","exact digests","retry only file check","archived app","unchanged history"],
  limits:["simulated external file edits","no model or phone","no package"],
  async prepare(config) {fixture=await studioProject(config);},
  async run(context) {
    const {page,step}=context;
    const board=await studioPage(context);
    const {dialog,section,action,api,button,fill,capture}=board;
    const select=()=>dialog().getByLabel(/^项目目录/).selectOption({label:fixture.project});
    const pane=()=>dialog().locator("[data-run-compare]");
    const row=i=>pane().locator("li").nth(i);
    const state=name=>dialog().locator('[data-run-state="'+name+'"]').waitFor();
    const requests=[];
    page.on("request",request=>{
      if (request.url().endsWith("/api/studio") && request.method()==="POST" &&
        request.postDataJSON()?.action==="run.compare") requests.push(request.postDataJSON());
    });
    let runId,failed,done;
    const receipt=()=>api("?view=run&id="+runId);
    const reopen=async()=>{
      await section("tasks");
      await dialog().locator('[data-studio-run="'+runId+'"]').click();
      await state("completed");
      await button(/^核对当前版本/).click();
    };
    const compare=async (states,again=false)=>{
      const snapshot=await action("run.compare",button(again?"再次核对":"开始核对"));
      assert.deepEqual(snapshot.items.map(item=>item.state),states);
      const req=requests.at(-1);
      assert.deepEqual(Object.keys(req).sort(),["action","id","revision"]);
      assert.equal(req.id,runId);
      await button("复制对比结果").waitFor();
      for (const [i,key] of states.entries()) assert.equal(await row(i).getAttribute("data-comparison"),key);
      return snapshot.items;
    };

    await step("same-document-in-two-roles",async()=>{
      await section("library");
      await button("添加资料").click();
      await button("项目文件").click();
      await select();
      await fill(/^项目内的相对路径/,"guide.md");
      const doc=await action("source.file",button("保存资料"));
      await dialog().getByText(original).waitFor();
      await section("apps");
      const spec={icon:"list",title:"海港文集 · 交稿检查",steps:[
        {kind:"search",title:"查找初版",text:"初版"},
        {kind:"check",title:"核对交稿文件",text:"guide.md",contains:"PASS"},
        {kind:"report",title:"生成回执",text:"检查完成，原稿为 {{@1}}"},
      ]};
      await dialog().locator('input[type="file"]').setInputFiles({
        name:"check.piora.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify({format:"piora.app",version:1,spec})),
      });
      await button("连接与用量").click();
      await select();
      await dialog().getByRole("checkbox",{name:/guide\.md/}).check();
      const app=await action("app.save",button("保存应用"));
      assert.deepEqual(app.binding.sources,[doc.id]);
      runId=(await action("run.start",dialog().locator("[data-run-app]"))).id;
      await state("failed");
      failed=await receipt();
      assert.equal(failed.attempts[1].proofs[0].label,"fileMismatch");
      await button(/^核对当前版本/).click();
      await button("开始核对").waitFor();
      assert.equal(await dialog().getByText(/已保存 · 海港文集/).count(),0);
      assert.equal(requests.length,0);
      assert.equal(await pane().locator("li").count(),2);
      await capture("02-resources");
    });
    await step("a-check-that-failed-still-failed",async()=>{
      const same=await compare(["same","same"]);
      assert.deepEqual(same.map(i=>i.digest),[hash(original),hash(original)]);
      await row(1).getByText("当时未通过原检查").waitFor();
      assert.deepEqual(await receipt(),failed);
      await capture("03-same");
    });
    await step("distinguish-a-file-change-from-a-library-update",async()=>{
      await writeFile(fixture.guide,revision);
      assert.equal(requests.length,1);
      const current=await compare(["same","changed"],true);
      assert.deepEqual(current.map(i=>i.digest),[hash(original),hash(revision)]);
      await row(1).locator("summary").click();
      const values=await row(1).locator("code").allTextContents();
      assert.deepEqual(values,[hash(original),hash(revision)]);
      assert.deepEqual(await receipt(),failed);
      await capture("04-changed");
      await narrowStudio({...board,capture:async name=>{
        await pane().evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
        const rect=await row(1).boundingBox();
        assert.ok(rect && rect.y>0 && rect.y+rect.height<=840);
        assert.equal(await dialog().getByText(/已保存 · 海港文集/).count(),0);
        await capture(name);
      }},"05-small",360);
    });
    await step("retry-is-an-explicit-separate-action",async()=>{
      await action("run.control",button("重试本步"));
      await state("completed");
      assert.equal(await button("复制对比结果").count(),0);
      await button(/^核对当前版本/).click();
      done=await receipt();
      assert.deepEqual(done.attempts.map(a=>a.state),["done","failed","done","done"]);
      const current=await compare(["same","same"]);
      assert.deepEqual(current.map(i=>i.digest),[hash(original),hash(revision)]);
      assert.equal(await pane().getByText("当时未通过原检查").count(),0);
    });
    await step("library-refresh-does-not-update-the-run",async()=>{
      await section("library");
      await button(/guide\.md/).click();
      await action("source.refresh",button("刷新原文件"));
      await dialog().getByText(revision).waitFor();
      await reopen();
      const current=await compare(["changed","same"]);
      assert.deepEqual(current.map(i=>i.digest),[hash(revision),hash(revision)]);
      assert.deepEqual(await receipt(),done);
      await capture("06-updated");
    });
    await step("archived-grant-returns-neither-bytes-nor-hashes",async()=>{
      await button("打开应用").click();
      await button("归档").click();
      await action("app.flag",button("确认"));
      await reopen();
      assert.deepEqual(await compare(["detached","detached"]),[{state:"detached"},{state:"detached"}]);
      assert.equal(requests.length,5);
      assert.deepEqual(await receipt(),done);
      await capture("07-archived");
    });
  },
};
