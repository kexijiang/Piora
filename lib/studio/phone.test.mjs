import test from "node:test";
import assert from "node:assert/strict";
import { X509Certificate, randomUUID } from "node:crypto";
import { createServer, get } from "node:https";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-link-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { createIdentity } = await jiti.import("./phone/certificate.ts");
const { PhoneLink, parseGrant } = await jiti.import("./phone/server.ts");
const { phoneCommand, bindPhone } = await jiti.import("./phone/access.ts");
const { upsertApp, setFlag } = await jiti.import("./catalog.ts");
const { write } = await jiti.import("./database.ts");
const { admit, claim, finish, control, linkSession } = await jiti.import("./runs.ts");
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const create = () => write(db => upsertApp(db, {
  spec: { title: "Reports", fields: [], steps: [{ title: "Show", kind: "confirm", text: "private prompt" }] },
  binding: { project: "private root", model: "private model" },
}));
const grantFor = app => ({
  apps: [{ id: app.id, revision: app.revision }], host: "127.0.0.1", language: "en", control: false, launch: false,
});
const runner = { wake() {}, cancel() {} };
test("a pairing cancelled while binding cannot leave a late browser listener open",async()=>{
  const link = new PhoneLink(grantFor(create()),runner);
  const pending = link.start();
  await link.close();
  await assert.rejects(pending,/abort|link/i);
  assert.equal(link.status().state,"off");
  assert.equal(link.server.listening,false);
});
test("real ephemeral TLS server certificate verifies only the selected address; key rotates", async () => {
  const identity = createIdentity("127.0.0.1");
  const cert = new X509Certificate(identity.cert);
  assert.equal(cert.fingerprint256, identity.fingerprint);
  assert.ok(cert.checkIP("127.0.0.1"));
  assert.ok(!cert.checkIP("192.168.1.3"));
  assert.equal(cert.ca, false);
  assert.notEqual(createIdentity("127.0.0.1").fingerprint, identity.fingerprint);
  const server = createServer(identity, (_, res) => res.end("ok"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const result = await new Promise((resolve,reject) => {
      get({ hostname: "127.0.0.1", port: server.address().port, ca: identity.cert }, res => {
        res.resume(); resolve(res.socket.authorized);
      }).on("error", reject);
    });
    assert.equal(result, true);
  } finally { server.close(); }
});
test("pairing requires matching desktop confirmation, claims are single use, and closing invalidates the listener", async () => {
  const app = create();
  const link = new PhoneLink(grantFor(app), runner);
  const { url, code } = await link.start();
  assert.ok(Number(new URL(url).port) >= 20_000);
  const origin = new URL(url).origin;
  const post = async (data, token = "", from = origin) => fetch(url + "link", { method: "POST", headers: {
    Origin: from, "Content-Type": "application/json", Authorization: "Bearer " + token,
  }, body: JSON.stringify(data), signal: AbortSignal.timeout(3000) });
  try {
    assert.equal((await fetch(url + "api/models")).status, 404);
    assert.equal((await post({ action: "overview" })).status, 403);
    assert.equal((await post({ action: "pair", code }, "", "https://invalid.test")).status, 403);
    assert.equal((await post({ action: "pair", code: "bad" })).status, 401);
    const { claim, challenge } = await (await post({ action: "pair", code })).json();
    assert.ok(claim && challenge);
    assert.equal((await post({ action: "pair", code })).status, 409);
    assert.deepEqual(await (await post({ action: "claim", claim })).json(), { pending: true });
    assert.throws(() => link.approve("wrong"), { status: 409 });
    link.approve(challenge);
    const { token } = await (await post({ action: "claim", claim })).json();
    assert.ok(token);
    assert.equal((await post({ action: "claim", claim })).status, 403);
    assert.equal((await post({ action: "run" }, token)).status, 403);
    const { apps } = await (await post({ action: "overview" }, token)).json();
    assert.equal(apps.length, 1);
    assert.ok(!JSON.stringify(apps).includes("private"));
  } finally { await link.close(); }
  assert.equal(link.status().state, "off");
  await assert.rejects(fetch(url));
});
test("mobile tasks keep numeric limits even if the submitting form omitted validation", () => {
  const app = write(db=>upsertApp(db,{spec:{
    title:"Count", fields:[{name:"n",kind:"number",whole:true,nonnegative:true,required:true}],
    steps:[{kind:"record",title:"Save"}],
  }}));
  const scope = grantFor(app);
  const launch = bindPhone({...scope,launch:true});
  const show = grant=>phoneCommand(grant,{action:"overview"},runner);
  assert.deepEqual(show(scope).apps[0].fields, []);
  assert.deepEqual(show(launch).apps[0].fields, app.spec.fields);
  const submit=n=>phoneCommand(launch,{action:"run",appId:app.id,revision:1,key:randomUUID(),inputs:{n}},runner);
  assert.throws(()=>submit("-1"), {status:400});
  assert.throws(()=>submit("0.4"), {status:400});
  assert.equal(show(launch).runs.length,0);
  assert.equal(submit("4.0").id,show(launch).runs[0].id);
});
test("mobile controls cannot access another app, a changed definition, desktop-only operations or a stale answer", () => {
  const a = create(), b = create(), grant = { ...grantFor(a), control: true, launch: true };
  assert.throws(() => parseGrant({ ...grant, host: "0.0.0.0" }));
  const request = app => ({ appId: app.id, revision: app.revision, inputs: {}, key: randomUUID() });
  const other = write(db => admit(db, request(b)));
  assert.throws(() => phoneCommand(grant, { action: "cancel", id: other.id, revision: 1 }, runner), { status: 403 });
  assert.throws(() => phoneCommand(grant, { action: "run", ...request(b) }, runner), { status: 403 });
  const start = { action: "run", ...request(a) };
  const { id } = phoneCommand(grant, start, runner);
  assert.equal(phoneCommand(grant, start, runner).id, id);
  write(db => claim(db, id, "runner"));
  const pending = write(db => finish(db, id, "runner", { output: "Continue?", wait: true, proofs: [] }));
  assert.throws(() => phoneCommand(grant, { action: "retry", id, revision: pending.revision }, runner));
  const answer = { action: "answer", id, revision: pending.revision, answer: "OK" };
  phoneCommand(grant, answer, runner);
  assert.throws(() => phoneCommand(grant, answer, runner), { status: 409 });
  write(db => upsertApp(db, { ...a, spec: { ...a.spec, title: "New" } }));
  assert.throws(() => phoneCommand(grant, { action: "overview" }, runner), { status: 403 });
});

test("archiving and restoring between two polls cannot revive a grant; a new pairing works", async () => {
  const app = create();
  const grant = bindPhone(grantFor(app));
  const link = new PhoneLink(grant,runner);
  const { url } = await link.start();
  try {
    const flag = (flag,value) => write(db => setFlag(db,{id:app.id,revision:1,flag,value}));
    flag("pinned",true);
    assert.equal(link.status().state,"pairing");
    flag("archived",true);
    flag("archived",false);
    assert.equal(link.status().state,"off");
    assert.throws(() => phoneCommand(grant,{action:"overview"},runner),{status:403});
    assert.equal(phoneCommand(bindPhone(grantFor(app)),{action:"overview"},runner).apps.length,1);
    await assert.rejects(fetch(url));
  } finally { await link.close(); }
});

function enqueue(db,app,now=Date.now()) {
  return admit(db,{appId:app.id,revision:app.revision,key:randomUUID(),inputs:{}},"manual",undefined,now);
}
test("an older question survives recent activity, every section pages separately, and read-only omits private text", () => {
  const app = create(), grant = grantFor(app);
  const {waiting,cancelled} = write(db => {
    const pending = enqueue(db,app,10);
    claim(db,pending.id,"r",11);
    const waiting = finish(db,pending.id,"r",{output:"private question",proofs:[],wait:true},12);
    const cancelled = [];
    for (let i=0; i<75; i++) {
      const run = enqueue(db,app,100+i);
      if (i < 52) cancelled.unshift(control(db,run.id,1,"cancel","",200+i).id);
      else if (i < 61) control(db,run.id,1,"pause","",200+i);
    }
    return {waiting,cancelled};
  });
  const read = phoneCommand(grant,{action:"overview"},runner);
  assert.equal(JSON.stringify(read).includes("private"),false);
  assert.equal(read.paging.review.count,10);
  assert.equal(read.paging.active.count,14);
  assert.equal(read.paging.recent.count,52);
  assert.equal(read.runs.length,24);
  assert.equal(read.runs[0].id,waiting.id);
  const controlGrant = {...grant,control:true};
  const view = pages => phoneCommand(controlGrant,{action:"overview",pages},runner);
  assert.equal(view({}).runs[0].preview,"private question");
  assert.deepEqual(view({review:1,active:99}).paging.active,{page:1,count:14,more:false});
  const ids = [];
  for (let recent=0;recent<7;recent++) ids.push(...view({recent}).runs.filter(r=>r.state==="cancelled").map(r=>r.id));
  assert.deepEqual(ids,cancelled);
  assert.throws(() => view({review:-1}));
});
test("only complete reports offer a reading view, preserving the original excerpt", () => {
  for(const [kind,content,report] of [
    ["report","## Snow\n\n**Done**",true], ["text","## Snow",false],
    ["report","## Snow\n\n"+"a".repeat(2100),false], ["confirm","## Your turn",false],
  ]) {
    const app=write(db=>upsertApp(db,{spec:{title:"Notes",fields:[],steps:[{kind,title:"Show",text:content}]}}));
    write(db=>{
      const current=enqueue(db,app);
      claim(db,current.id,"phone");
      finish(db,current.id,"phone",{output:content,proofs:[],wait:kind==="confirm"});
    });
    const {runs:[item]}=phoneCommand({...grantFor(app),control:true},{action:"overview"},runner);
    assert.equal(Boolean(item.report),report);
    assert.equal(item.truncated,content.length>2000);
    assert.equal(item.preview,content.slice(0,2000));
  }
});

test("only designated outputs reach the receiver; diagnostics, tool IDs, hidden steps and long answer controls stay on desktop", () => {
  const app = create(), grant = {...grantFor(app),control:true};
  const waiting = write(db => {
    const first = enqueue(db,app);
    claim(db,first.id,"r");
    linkSession(db,first.id,"r",{sessionId:"private-session",commandId:"private-command"});
    finish(db,first.id,"r",{output:"private-answer",error:"private-path",proofs:[{kind:"model",label:"private-proof"}]});
    const long = enqueue(db,app);
    claim(db,long.id,"r");
    return finish(db,long.id,"r",{output:"q".repeat(2010),wait:true,proofs:[]});
  });
  const view = phoneCommand(grant,{action:"overview"},runner);
  assert.equal(JSON.stringify(view).includes("private"),false);
  assert.equal(view.runs[0].preview.length,2000);
  assert.equal(view.runs[0].truncated,true);
  assert.throws(() => phoneCommand(grant,{action:"answer",id:waiting.id,revision:waiting.revision,answer:"ok"},runner),{status:409});
});

test("a tool-capable mobile run requires the desktop grant and confirmation on each launch or continuation", () => {
  const app = write(db => upsertApp(db, {spec:{title:"Tools",fields:[],steps:[
    {kind:"confirm",title:"Question",text:"ok?"},{kind:"agent",title:"Check",text:"Inspect the document"},
  ]}}));
  const base = grantFor(app);
  assert.doesNotThrow(() => bindPhone(base));
  assert.throws(() => bindPhone({...base,control:true}),{status:403});
  assert.throws(() => bindPhone({...base,launch:true}),{status:403});
  const grant = bindPhone({...base,control:true,launch:true,tools:true});
  const start = {action:"run",appId:app.id,revision:1,inputs:{},key:randomUUID()};
  assert.throws(() => phoneCommand(grant,start,runner),{status:409});
  const {id} = phoneCommand(grant,{...start,allowTools:true},runner);
  const run = write(db => {
    claim(db,id,"r");
    return finish(db,id,"r",{output:"ok?",wait:true,proofs:[]});
  });
  const answer = {action:"answer",id,revision:run.revision,answer:"go"};
  assert.throws(() => phoneCommand(grant,answer,runner),{status:409});
  assert.equal(phoneCommand(grant,{...answer,allowTools:true},runner).id,id);
});
