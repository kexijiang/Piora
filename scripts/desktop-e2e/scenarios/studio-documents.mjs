import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { documentFixtures } from "../../studio/document-fixtures.mjs";
import { fixtureBrowserPid, menuDialog } from "../browser-menu-dialog.mjs";
import { studioPage } from "./studio.mjs";
import { studioProject } from "./studio-flow.mjs";
import { studioProvider } from "../studio-provider.mjs";
import JSZip from "jszip";

let provider;
export const studioDocuments = {
  id:"studio-documents",
  mode:"loopback-model",
  scope:"Real Electron UI and Node document parsers. A local provider generates a known answer with one unmatched number.",
  coverage:["batch import with a rejected file","DOCX, worksheet values and PDF text layer","scoped app Q&A",
    "verify and export numbered excerpts to Markdown or Word","render and switch back to source text","edit and remove referenced materials, reload run"],
  limits:["synthetic documents","Windows save dialog","no OCR","no third-party credentials or model quality"],
  async prepare(context) {
    const {project} = await studioProject(context);
    provider = await studioProvider(context,project);
  },
  async run(context) {
    const { step, directory, waitUntil } = context;
    const { dialog, section, fill, capture, button, api, action, open } = await studioPage(context);
    let run, app, note;
    const panel = () => dialog().locator("[data-studio-citation]");
    const click = async name => {
      await button(new RegExp("^核对出处 .*" + name)).first().click();
      await panel().waitFor();
    };
    const reopen = async () => {
      await section("tasks");
      await dialog().locator('[data-studio-run="'+run.id+'"]').click();
      await dialog().locator('[data-run-state="completed"]').waitFor();
    };
    await step("upload-documents-and-check-text",async () => {
      await section("library");
      await button("导入文档").click();
      await dialog().getByLabel("选择文档").setInputFiles(await documentFixtures());
      await button("导入所选文档").click();
      await button("返回资料库").waitFor();
      await waitUntil(() => button("返回资料库").isEnabled(),"all uploads complete");
      await capture("02-documents");
      assert.equal(await button("查看").count(),3);
      const data = (await api()).sources;
      assert.equal(data.length,3);
      assert.ok(data.every(item => item.kind === "upload"));
      const text = async title => (await api("?view=source&id=" + data.find(s=>s.title===title).id)).body;
      assert.match(await text("稿件流程.docx"),/纸质校样寄出时间，周三下午三点/);
      const values = await text("内部明细.xlsx");
      assert.match(values,/DO_NOT_SHARE_SCOPE 校样寄出\t印数\t1200/);
      assert.doesNotMatch(values,/6\*200/);
      assert.match(await text("guide.pdf"),/\[1\]\s+Piora workspace/);
      assert.ok(await button("导入所选文档").isEnabled());
      await button("导入所选文档").click();
      await waitUntil(() => button("返回资料库").isEnabled(),"retry rejected file only");
      assert.equal((await api()).sources.length,3);
      await button("返回资料库").click();
      await fill("输入关键词查找原文","workspace");
      await action("source.search",button("检索"));
      await button("定位原文").click();
      assert.match(await dialog().locator("mark").innerText(),/Piora workspace/);
      await capture("03-pdf");
    });
    await step("create-research-app-with-selected-materials",async () => {
      await section("library");
      await button("添加资料").click();
      await fill("资料名称","交接勘误");
      await fill("正文","校样寄出后送往东侧收发室。");
      note = await action("source.note",button("保存资料"));
      await button("编辑资料").waitFor();
      await section("library");
      for (const title of ["交接勘误","稿件流程.docx"]) {
        await dialog().getByRole("checkbox",{name:"选择资料 "+title}).check();
      }
      await button("做成问答应用").click();
      app = await action("app.save",button("保存应用"));
      assert.equal(app.binding.sources.length,2);
      assert.ok(app.binding.sources.includes(note.id));
      await dialog().getByRole("textbox",{name:/^问题/}).fill("校样寄出 [1]");
      run = await action("run.start",dialog().locator("[data-run-app]"));
      await waitUntil(async () => {
        assert.deepEqual(provider.failures,[]);
        return dialog().locator('[data-run-state="completed"]').isVisible();
      },"complete cited report");
      assert.equal(provider.calls.filter(row=>row.kind==="citations").length,1);
      const detail = await api("?view=run&id="+run.id);
      const result = detail.attempts.at(-1);
      assert.equal(result.citations.spans.length,2,"skip the question's own number");
      assert.deepEqual(result.citations.unmatched,[99]);
      const report = dialog().locator("[data-report-text]");
      await report.getByRole("heading",{name:"校样寄出 [1]",exact:true}).waitFor();
      await report.getByRole("cell",{name:"周三 15:00",exact:true}).waitFor();
      assert.equal(await report.getByRole("button",{name:/核对出处/}).count(),2);
      assert.equal(await report.locator("strong").innerText(),"核对");
      await button("原文").click();
      assert.equal(await report.locator("pre").textContent(),result.output);
      await button("排版").click();
      await report.locator("table").waitFor();
      await capture("03a-typeset");
      await dialog().getByText(/以下编号.*99/).first().waitFor();
      await click("稿件流程");
      assert.match(await panel().innerText(),/周三下午三点/);
      await capture("04-report");
      await panel().getByRole("button",{name:"定位原文"}).click();
      assert.match(await dialog().locator("mark").innerText(),/周三下午三点/);
    });
    await step("export-citations-through-windows-save",async () => {
      await button("返回").click();
      const pid = await fixtureBrowserPid(context.getBrowser());
      const path = join(directory,"excerpts.md");
      await button("导出结果").click();
      const include=dialog().getByRole("checkbox",{name:/附上引用原文/});
      assert.ok(!await include.isChecked());
      const saveWord=async name=>{
        const dest=join(directory,name+".docx");
        await button("Word 文档").click();
        await menuDialog(pid,"save-export",directory,dest);
        const data=await waitUntil(()=>readFile(dest).catch(()=>false),"Word document");
        const files=await JSZip.loadAsync(data,{checkCRC32:true});
        return files.file("word/document.xml").async("string");
      };
      const plain=await saveWord("result");
      assert.match(plain,/<w:tbl>/);
      assert.match(plain,/周三 15:00/);
      assert.match(plain,/以下编号.*99/);
      assert.doesNotMatch(plain,/DO_NOT_SHARE_SCOPE|纸质校样寄出时间|SHA-256|piora_ref/);
      await include.check();
      await capture("04a-export");
      const doc=await saveWord("annotated");
      assert.equal((doc.match(/<w:bookmarkStart /g)||[]).length,2);
      assert.equal((doc.match(/<w:hyperlink /g)||[]).length,2);
      assert.match(doc,/纸质校样寄出时间/);
      assert.equal((doc.match(/SHA-256/g)||[]).length,2);
      assert.doesNotMatch(doc,/DO_NOT_SHARE_SCOPE|Piora workspace|piora_ref_99/);
      await button("Markdown 文本").click();
      await menuDialog(pid,"save-export",directory,path);
      const content = await waitUntil(()=>readFile(path,"utf8").catch(()=>false),"annotated export");
      assert.match(content,/## 引用原文/);
      assert.match(content,/> 纸质校样寄出时间/);
      assert.match(content,/> 校样寄出后送往东侧收发室/);
      assert.equal((content.match(/SHA-256/g)||[]).length,2);
      assert.doesNotMatch(content,/DO_NOT_SHARE_SCOPE|Piora workspace|### \[99\]/);
    });
    await step("edit-and-remove-without-changing-old-citations",async () => {
      await click("交接勘误");
      await panel().getByRole("button",{name:"定位原文"}).click();
      await button("编辑资料").click();
      await fill("正文","校样寄出后送往新址。");
      const changed = await action("source.note",button("保存资料"));
      assert.notEqual(changed.digest,note.digest);
      await button("编辑资料").waitFor();
      await reopen();
      await click("交接勘误");
      await panel().getByText(/运行后已更新/).waitFor();
      assert.match(await panel().innerText(),/东侧收发室/);
      await capture("05-source-changed");
      await panel().getByRole("button",{name:"查看新版"}).click();
      await dialog().getByText(/这里展示当前版本/).waitFor();
      assert.equal(await dialog().locator("mark").count(),0);
      assert.match(await dialog().locator("pre").innerText(),/新址/);
      await button("移除资料").click();
      await action("source.delete",button("确认"));
      await button("添加资料").waitFor();
      await context.reload();
      await open();
      await reopen();
      await click("交接勘误");
      assert.match(await panel().innerText(),/资料库已无此项/);
      assert.match(await panel().innerText(),/东侧收发室/);
      await capture("06-source-deleted");
      await button("打开应用").click();
      await dialog().locator("[data-run-app]").waitFor();
      assert.ok(await dialog().locator("[data-run-app]").isDisabled());
      assert.equal(provider.calls.filter(row=>row.kind==="citations").length,1);
      assert.deepEqual(provider.failures,[]);
    });
  },
};
