import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createJiti } from "jiti";
import { pdfFixture } from "../../scripts/studio/document-fixtures.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(),"piora-folder-")));
process.env.PI_CODING_AGENT_DIR = home;
const jiti = createJiti(import.meta.url);
const { allowFileRoot } = await jiti.import("../allowed-roots.ts");
const { write, transact } = await jiti.import("./database.ts");
const { folderAction } = await jiti.import("./folders/actions.ts");
const { documentKey, visibleName } = await jiti.import("./folders/selection.ts");
const { digest } = await jiti.import("./files.ts");
const { sources, sourceText, search, putSource, deleteSource } = await jiti.import("./library.ts");
const { upsertApp } = await jiti.import("./catalog.ts");
const { admit } = await jiti.import("./runs.ts");
const { enableRule, disableRule } = await jiti.import("./rules.ts");

let project;
test.beforeEach(() => {
  project = join(home,randomUUID());
  mkdirSync(project);
  process.env.PI_CODING_AGENT_DIR = join(home,randomUUID());
  allowFileRoot(project);
});
test.after(() => rmSync(home,{recursive:true,force:true,maxRetries:5}));

function file(path, text = "Unselected paper boat") {
  const entry = join(project,path);
  mkdirSync(dirname(entry),{recursive:true});
  writeFileSync(entry,text);
  return entry;
}
const call = (type,opts = {},signal = new AbortController().signal) =>
  folderAction("source.folder." + type,{project,...opts},signal);
const scan = opts => call("scan",opts);
const review = (files,opts) => call("review",{...opts,files});
const link = (files,opts) => call("link",{...opts,files});
const read = src => transact(db => sourceText(db,src.id));
const failure = message => error => error.message === message;
const stale = failure("folderChanged");

test("listing is shallow by default. It has no document contents and names only browseable files",async () => {
  file("notes/a.md","DO-NOT-RETURN-ME");
  file("notes/二/论文.pdf");
  file("other/idea.txt");
  file("notes/empty.txt","");
  truncateSync(file("notes/huge.docx"),8*1024*1024+1);
  for (const name of [".ssh/key.md","node_modules/t.md","build/b.md",".draft.txt","~$draft.docx","api-key.csv",
    "密钥.md","account secrets.xlsx","privatekey.txt","data.json","config.ts","bleed\u202e.pdf","script.exe.md.exe"]) {
    const path = "notes/" + name;
    file(path);
  }
  const shallow = await scan({folder:"notes"});
  assert.deepEqual(shallow.folders,["notes/二"]);
  assert.deepEqual(shallow.documents.map(x=>x.path),["notes/a.md"]);
  assert.equal(shallow.documents[0].link,"new");
  assert.equal(shallow.limited,false);
  assert.equal(shallow.excluded.size,2);
  assert.equal(shallow.excluded.other,3);
  assert.equal(shallow.excluded.hidden,10);
  assert.ok(!JSON.stringify(shallow).includes("DO-NOT-RETURN-ME"));
  assert.ok(!JSON.stringify(shallow).includes("privatekey"));
  assert.deepEqual((await scan({folder:"notes",nested:true})).documents.map(x=>x.path).sort(),["notes/a.md","notes/二/论文.pdf"]);
  assert.equal(transact(sources).length,0);
});

test("server checks the exact grant, directory, depth, suffix, duplicates, link count and count limits on every action",async()=>{
  file("notes/deep/a.md");
  file("other/b.md");
  file("notes/deep/c.log");
  file("notes/.etc/x.txt");
  for (const name of [".env",".X","..","foo\\bar","~test","token.md","COM2",".git","Secret Key.md","id_rsa.docx"]) {
    assert.equal(visibleName(name),false,name);
  }
  await assert.rejects(scan({project:home}),failure("folderProject"));
  await assert.rejects(scan({project:join(project,"notes",".etc")}),failure("folderProject"));
  await assert.rejects(scan({project:"\\\\remote\\share"}),{status:403});
  for (const folder of ["../other","../","/a","C:\\notes","notes/.etc","notes/./deep","notes/a:stream"]) {
    await assert.rejects(scan({folder}),{status:403});
  }
  const scope={folder:"notes",nested:true};
  const [doc]=(await scan(scope)).documents;
  assert.equal(doc.path,"notes/deep/a.md");
  for (const path of ["other/b.md","notes/deep/c.log","notes/.etc/x.txt","notes/../other/b.md",
    "notes/"+ "sub/".repeat(7)+"x.md"]) {
    await assert.rejects(review([{...doc,path}],scope),{status:403});
    await assert.rejects(link([{...doc,path,token:"x"}],scope),{status:403});
  }
  await assert.rejects(review([doc],{folder:"notes"}),{status:403});
  await assert.rejects(review([doc,{...doc,path:"notes\\deep\\a.md"}],scope),failure("folderDuplicate"));
  await assert.rejects(review([],scope),failure("folderEmpty"));
  await assert.rejects(review(Array(33).fill(doc),scope),/Invalid list/);
  assert.equal(documentKey(project,doc.path),documentKey(join(project,"notes"),"deep\\a.md"));
  if (process.platform === "win32") await assert.rejects(review([doc,{...doc,path:"notes/DEEP/a.md"}],scope),failure("folderDuplicate"));
  assert.equal(transact(sources).length,0);
});

test("directory links, new hard links and files replaced after enumeration are never indexed",async () => {
  const source = file("real/n.txt");
  symlinkSync(dirname(source),join(project,"link"),process.platform==="win32"?"junction":"dir");
  const {folders,documents}=await scan({nested:true});
  assert.deepEqual(folders,["real"]);
  assert.equal(documents.length,1);
  await assert.rejects(scan({folder:"link"}),failure("folderUnavailable"));
  const opts={nested:true};
  const checked=await review(documents,opts);
  linkSync(source,join(project,"alternate.txt"));
  assert.deepEqual((await scan(opts)).documents,[]);
  assert.equal((await review(documents,opts))[0].status,"changed");
  await assert.rejects(link(checked,opts),stale);
  unlinkSync(source);
  file("real/n.txt","Other words");
  await assert.rejects(link(checked,opts),stale);
  assert.equal(transact(sources).length,0);
});

test("review isolates malformed documents, applies only the selected bytes and is retryable after losing a receipt",async () => {
  file("chapter.md"," \r\n小船到了城北的渡口。\r\n落潮了。 ");
  file("broken.docx","not a ZIP archive");
  file("empty.md","  \t\n");
  file("numbers.tsv","Price\tQuantity\n5\t6");
  file("pdf.pdf",pdfFixture());
  file("bad.txt",Buffer.from([255,255,255]));
  const all = await review((await scan()).documents);
  const chapter = all.find(x=>x.path==="chapter.md");
  assert.equal(chapter.status,"new");
  assert.equal(chapter.excerpt,"小船到了城北的渡口。\n落潮了。");
  assert.ok(all.find(x=>x.path==="pdf.pdf").excerpt.includes("Piora workspace"));
  assert.deepEqual(all.filter(x=>x.status==="unreadable").map(x=>x.path).sort(),["bad.txt","broken.docx","empty.md"]);
  assert.equal(transact(sources).length,0);
  const chosen=[chapter,all.find(x=>x.path==="numbers.tsv")].map(x=>({...x,title:"forged",body:"never",id:"forged",project:home}));
  const receipt=await link(chosen);
  assert.deepEqual(receipt.map(x=>x.status),["new","new"]);
  assert.deepEqual(receipt.map(x=>x.title),["chapter.md","numbers.tsv"]);
  assert.equal(read(receipt[0]).body,chapter.excerpt);
  assert.equal(read(receipt[0]).project,project);
  assert.equal(transact(db=>search(db,"城北的渡口"))[0].sourceId,receipt[0].id);
  const repeated=await link(chosen);
  assert.deepEqual(repeated.map(x=>[x.id,x.status,x.revision]),receipt.map(x=>[x.id,"same",1]));
  assert.equal(transact(sources).length,2);
  assert.deepEqual((await scan()).documents.filter(x=>x.link==="linked").map(x=>x.path),["chapter.md","numbers.tsv"]);
});

test("a changed selection, token, consumer or file aborts the entire transaction",async()=>{
  file("a.txt","first");
  file("b.txt","second");
  const docs=(await scan()).documents;
  const [a,b]=await review(docs);
  for (const token of ["bogus",a.token,b.token.slice(0,64)+"0".repeat(64)]) {
    await assert.rejects(link([a,{...b,token}]),stale);
  }
  await assert.rejects(link([a,b],{nested:true}),stale);
  assert.equal(transact(sources).length,0);
  file("b.txt","new second");
  await assert.rejects(link([a,b]),stale);
  const updated=await review(docs);
  assert.deepEqual(updated.map(i=>i.status),["new","changed"]);
  assert.equal(transact(sources).length,0);
  const both=await review((await scan()).documents);
  const [old]=await link([both[1]]);
  await assert.rejects(link(both),stale);
  assert.deepEqual(transact(sources).map(r=>r.id),[old.id]);
  const refreshed=await review((await scan()).documents);
  write(db=>deleteSource(db,old.id,old.revision));
  await assert.rejects(link(refreshed),stale);
  assert.equal(transact(sources).length,0);
  // Roll back the first INSERT and its FTS rows even on an unexpected error in SQLite.
  write(db=>db.exec("CREATE TRIGGER disk_failure BEFORE INSERT ON sources WHEN NEW.body='new second' BEGIN SELECT RAISE(ABORT,'disk failure'); END"));
  await assert.rejects(link(both),/disk failure/);
  assert.equal(transact(sources).length,0);
  assert.deepEqual(transact(db=>search(db,"first")),[]);
});

test("preview binds app versions, running requests and enabled rules. No actual inputs are exposed",async()=>{
  file("rules.txt","red");
  const latest=async()=>review((await scan()).documents);
  const [src]=await link(await latest());
  file("rules.txt","blue");
  const plain=await latest();
  const app=write(db=>upsertApp(db,{
    spec:{title:"核实颜色",fields:[{name:"secret",kind:"text"}],steps:[{title:"查资料",kind:"search",text:"颜色"}]},
    binding:{sources:[src.id]},
  }));
  await assert.rejects(link(plain,{acknowledge:true}),stale);
  const inUse=await latest();
  assert.deepEqual(inUse[0].apps,["核实颜色"]);
  assert.deepEqual(inUse[0].rules,[]);
  const rule=await enableRule({appId:app.id,appRevision:1,inputs:{secret:"unseen rule text"},name:"色样有变化",
    authorize:true,trigger:{kind:"source",sourceId:src.id}},Date.now(),async()=>({stamp:"1",event:"x"}));
  await assert.rejects(link(inUse,{acknowledge:true}),stale);
  const withRule=await latest();
  assert.deepEqual(withRule[0].rules,[rule.name]);
  assert.equal(withRule[0].pending,0);
  assert.equal(withRule[0].status,"updated");
  assert.deepEqual(withRule[0].prior,{revision:1,size:3});
  await assert.rejects(link(withRule),failure("folderConsent"));
  write(db=>admit(db,{appId:app.id,revision:1,key:randomUUID(),inputs:{secret:"unseen prompt"}}));
  await assert.rejects(link(withRule,{acknowledge:true}),stale);
  const both=await latest();
  assert.ok(!JSON.stringify(both).includes("unseen"));
  assert.equal(both[0].pending,1);
  assert.deepEqual(both[0].rules,["色样有变化"]);
  write(db=>disableRule(db,rule.id,1));
  await assert.rejects(link(both,{acknowledge:true}),stale);
  assert.equal(read(src).body,"red");
  const onlyTask=await latest();
  assert.equal(onlyTask[0].pending,1);
  assert.deepEqual(onlyTask[0].rules,[]);
  await assert.rejects(link(onlyTask),failure("folderConsent"));
  const [saved]=await link(onlyTask,{acknowledge:true});
  assert.equal(saved.id,src.id);
  assert.equal(saved.revision,2);
  assert.equal(read(src).body,"blue");
  assert.equal(transact(db=>search(db,"red")).length,0);
  assert.equal(transact(db=>search(db,"blue"))[0].sourceId,src.id);
  const current=await latest();
  assert.equal(current[0].status,"same");
  assert.equal(current[0].pending,0);
  assert.equal((await link(current))[0].revision,2);
});

test("different names for the same file preserve a user title but ambiguous links do not silently merge",async()=>{
  file("notes/paper.md","once");
  const saved=write(db=>putSource(db,{kind:"file",title:"My title",project:join(project,"notes"),path:"paper.md",body:"old",fileDigest:digest("old")}));
  const opts={folder:"notes"};
  const [before]=(await scan(opts)).documents;
  assert.equal(before.link,"linked");
  const one=await review([before],opts);
  assert.equal(one[0].title,saved.title);
  const [after]=await link(one,opts);
  assert.equal(after.id,saved.id);
  assert.equal(read(after).title,saved.title);
  assert.equal(read(after).project,saved.project);
  write(db=>putSource(db,{kind:"file",title:"More",project,path:"notes\\paper.md",body:"two"}));
  const listing=await scan(opts);
  assert.equal(listing.documents[0].link,"ambiguous");
  const two=await review(listing.documents,opts);
  assert.equal(two[0].status,"ambiguous");
  assert.ok(!("token" in two[0]));
  await assert.rejects(link(one,opts),stale);
  assert.deepEqual(transact(sources).map(s=>read(s).body).sort(),["once","two"]);
});

test("concurrent commits of the same preview return the same IDs without duplicated index rows",async()=>{
  for(let i=0;i<5;i++) file(i+".md","duplicate boat "+i);
  const docs=await review((await scan()).documents);
  const results=await Promise.all([link(docs),link(docs),link(docs)]);
  for(const receipt of results) {
    assert.deepEqual(receipt.map(f=>f.id),results[0].map(f=>f.id));
    assert.ok(receipt.every(f=>f.revision===1));
  }
  assert.equal(results.flat().filter(r=>r.status==="new").length,5);
  assert.equal(transact(sources).length,5);
  assert.equal(transact(db=>search(db,"duplicate")).length,5);
});

test("depth clipping is visible. Oversized text, byte budgets and aborted requests never save partial selections",async()=>{
  file("a/".repeat(7)+"deep.md");
  assert.equal((await scan({nested:true})).limited,true);
  file("large.md","a".repeat(500001));
  for(let i=0;i<3;i++)file(i+".txt",String(i).repeat(400001));
  const {documents}=await scan();
  const [large]=await review(documents.filter(d=>d.path==="large.md"));
  assert.equal(large.status,"tooLarge");
  await assert.rejects(review(documents),failure("folderLength"));
  for(let i=0;i<5;i++)truncateSync(file("bytes/"+i+".txt"),8*1024*1024);
  const opts={folder:"bytes"};
  await assert.rejects(review((await scan(opts)).documents,opts),failure("folderBytes"));
  const stop=new AbortController();
  const checking=call("review",{files:documents},stop.signal);
  stop.abort();
  await assert.rejects(checking,{name:"AbortError"});
  await assert.rejects(call("scan",{},stop.signal),{name:"AbortError"});
  assert.equal(transact(sources).length,0);
});
