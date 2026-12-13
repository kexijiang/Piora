import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioProject } from "./studio-flow.mjs";
import { studioPage, narrowStudio } from "./studio.mjs";

let project;
const route = "校样/北岸/导读.md";
const twin = "校样/南岸/导读.md";
const hide = /HIDDEN|NODE_SECRET|UNSELECTED|private-key|\.private|node_modules/;
const original = "潮汐钟写在渡口的小屋里。";
const revised = "潮汐钟在北岸图书馆，每天凌晨四点敲响。";
const text = "南岸的渡口每周三开放，先核对蓝色的票根。";
const chosen = (name, dialog) => dialog().getByRole("checkbox",{name,exact:true});

export const studioFolder = {
  id:"studio-folder",
  scope:"Real Electron with two same-name documents in separate subfolders and an isolated project. No external models.",
  coverage:["explicit traversal","metadata only","opt-in parsing","damaged file","racing file edit","atomic recheck",
    "scoped search and highlights","source selection to Q&A app","manual update with active rule","narrow layout"],
  limits:["cloud models","online-only files","enterprise storage permissions","network shares","packaged app"],
  async prepare(config) {
    ({ project } = await studioProject(config));
    for(const [name,body] of [[route,original],[twin,text],["校样/旧记录.txt","UNSELECTED"],
      ["校样/损坏.docx","not a document"],["校样/.private/backup.md","HIDDEN"],["校样/private-key.csv","HIDDEN"],
      ["校样/node_modules/package/guide.md","NODE_SECRET"]]) {
      await mkdir(join(project,name,".."),{recursive:true});
      await writeFile(join(project,name),body);
    }
  },
  async run(context) {
    const { step } = context;
    const board = await studioPage(context);
    const { section,dialog,button,action,fill,api,capture } = board;
    const scan = target=>action("source.folder.scan",button(target));
    const review = ()=>action("source.folder.review",button("检查所选"));
    const confirm = n=>button("确认关联 · "+n);
    const link = n=>action("source.folder.link",confirm(n));
    const pick = path=>chosen("选择 "+path,dialog);
    const selectProject = ()=>dialog().getByLabel(/^项目目录/).selectOption({label:project});
    const enter = async()=>{
      await section("library");
      await button("关联文件夹").click();
      await selectProject();
    };
    let first, second;
    await step("opt-in-browse-and-filter",async()=>{
      await enter();
      const root=await scan("查看目录");
      assert.deepEqual(root.folders,["校样"]);
      assert.deepEqual(root.documents.map(d=>d.path),["guide.md"]);
      const inner=await scan("进入 校样");
      assert.deepEqual(inner.folders.sort(),["校样/北岸","校样/南岸"]);
      assert.equal(inner.documents.length,2);
      await chosen("包含下级目录",dialog).check();
      const listing=await scan("查看目录");
      assert.equal(listing.documents.length,4);
      assert.doesNotMatch(JSON.stringify(listing),hide);
      assert.doesNotMatch(JSON.stringify(listing),/潮汐钟|蓝色的票根/);
      await fill("筛选文件名或路径","导读");
      await button("全选当前结果").click();
      assert.ok(await pick(route).isChecked());
      assert.ok(await pick(twin).isChecked());
      await fill("筛选文件名或路径","");
      await pick("校样/损坏.docx").check();
      assert.equal(await pick("校样/旧记录.txt").isChecked(),false);
      await capture("02-select");
      assert.equal((await api()).sources.length,0);
    });
    await step("check-only-selected-and-reject-stale-write",async()=>{
      const checked=await review();
      assert.equal(checked.length,3);
      assert.equal(checked.find(f=>f.path==="校样/损坏.docx").status,"unreadable");
      assert.doesNotMatch(JSON.stringify(checked),hide);
      await button("预览 "+route).click();
      await dialog().getByText(original,{exact:true}).waitFor();
      await capture("03-preview");
      await narrowStudio(board,"04-compact",360);
      await writeFile(join(project,twin),text+" 五月恢复夜航。");
      const [response]=await Promise.all([
        board.page().waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/api/studio") &&
          r.request().postDataJSON().action==="source.folder.link"),confirm(2).click(),
      ]);
      assert.equal(response.status(),409);
      assert.equal((await response.json()).error,"folderChanged");
      await dialog().getByRole("alert").getByText(/文件或引用发生了变化/).waitFor();
      await capture("05-stale");
      assert.equal((await api()).sources.length,0);
      assert.equal(await readFile(join(project,route),"utf8"),original);
    });
    await step("link-and-identify-the-correct-original",async()=>{
      await scan("重新查看目录");
      await pick(route).check(); await pick(twin).check();
      await review();
      const added=await link(2);
      first=added.find(f=>f.path===route);
      second=added.find(f=>f.path===twin);
      assert.equal(added.length,2);
      assert.equal(first.status,"new");
      assert.notEqual(first.id,second.id);
      await button("检索这些资料").waitFor();
      await capture("06-linked");
      await button("检索这些资料").click();
      await dialog().getByText("已选 2 份资料").waitFor();
      await fill("输入关键词查找原文","蓝色的票根");
      const hits=await action("source.search",button("检索"));
      assert.equal(hits.length,1);
      assert.equal(hits[0].sourceId,second.id);
      assert.match(hits[0].text,/五月恢复夜航/);
      await button("定位原文").click();
      assert.equal(await dialog().locator("mark").innerText(),text+" 五月恢复夜航。");
      await button("同一目录").click();
      assert.equal(await dialog().getByLabel("项目内的目录").inputValue(),"校样/南岸");
      assert.equal((await scan("查看目录")).documents[0].link,"linked");
      await button("返回").click(); await button("返回").click();
      assert.equal(await dialog().getByLabel("输入关键词查找原文").inputValue(),"蓝色的票根");
    });
    await step("save-a-scoped-app-and-a-future-schedule",async()=>{
      await button("清除选择").click();
      await fill("按名称或路径筛选","北岸");
      await button("选中筛选结果 · 1").click();
      await dialog().getByText("已选 1 份资料").waitFor();
      const outside=await action("source.search",button("检索"));
      assert.deepEqual(outside,[]);
      await fill("输入关键词查找原文","潮汐钟");
      const hits=await action("source.search",button("检索"));
      assert.deepEqual(hits.map(x=>x.sourceId),[first.id]);
      assert.match(await dialog().locator("main").innerText(),/北岸\/导读\.md/);
      await capture("07-scoped");
      await button("做成问答应用").click();
      await button("连接与用量").click();
      await fill("按名称或路径筛选","北岸");
      assert.ok(await dialog().getByRole("checkbox",{name:/导读.md.*北岸/}).isChecked());
      const app=await action("app.save",button("保存应用"));
      assert.deepEqual(app.binding.sources,[first.id]);
      await section("rules"); await button("新建规则").click();
      await fill("规则名称","北岸校样日检");
      const scope=dialog().locator("[data-execution-sources]");
      assert.match(await scope.innerText(),/北岸\/导读\.md · v1/);
      assert.doesNotMatch(await scope.innerText(),/南岸/);
      const kind=dialog().getByRole("combobox",{name:"触发条件",exact:true});
      await kind.selectOption("source");
      const linked=dialog().getByRole("combobox",{name:"已关联的资料",exact:true});
      assert.equal(await linked.inputValue(),first.id);
      assert.match(await linked.locator("option:checked").innerText(),/北岸\/导读\.md/);
      await kind.selectOption("time");
      await dialog().getByRole("combobox",{name:"频率",exact:true}).selectOption("daily");
      const hour=(new Date().getHours()+10)%24;
      await fill("时间",String(hour).padStart(2,"0")+":10");
      await fill("问题","潮汐钟在哪里？");
      await dialog().getByRole("checkbox",{name:/已核对输入/}).check();
      await capture("07b-scope");
      const active=await action("rule.enable",button("启用规则"));
      assert.ok(active.next>Date.now()+6*3600000);
      await writeFile(join(project,route),revised);
    });
    await step("review-before-updating-a-file-used-by-automation",async()=>{
      await enter();
      await fill("项目内的目录","校样");
      await chosen("包含下级目录",dialog).check();
      await scan("查看目录");
      await button("已关联").click();
      await button("全选当前结果").click();
      const checked=await review();
      assert.equal(checked.find(d=>d.path===twin).status,"same");
      assert.deepEqual(checked.find(d=>d.path===route).rules,["北岸校样日检"]);
      await dialog().getByText(revised,{exact:true}).waitFor();
      assert.ok(await confirm(2).isDisabled());
      await capture("08-impact");
      await dialog().getByRole("checkbox",{name:/我已核对这些引用/}).check();
      await chosen("保留 "+twin,dialog).uncheck();
      assert.ok(await confirm(1).isDisabled());
      await dialog().getByRole("checkbox",{name:/我已核对这些引用/}).check();
      const [updated]=await link(1);
      assert.equal(updated.id,first.id);
      assert.equal(updated.revision,2);
      assert.equal(updated.status,"updated");
      await button("检索这些资料").click();
      await fill("输入关键词查找原文","北岸图书馆");
      const result=await action("source.search",button("检索"));
      assert.deepEqual(result.map(r=>r.text),[revised]);
      const final=await api();
      assert.equal(final.sources.length,2);
      assert.equal(final.sources.find(s=>s.id===second.id).revision,1);
      assert.equal(final.runs.length,0);
      assert.equal(final.rules.length,1);
      await capture("09-current");
      await section("rules");
      await action("rule.disable",button("暂停规则"));
      assert.equal((await api()).rules[0].enabled,false);
    });
  },
};
