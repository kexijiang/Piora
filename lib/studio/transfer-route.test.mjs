import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { randomUUID } from "node:crypto";
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { dirname,join,resolve,relative } from "node:path";
import { tmpdir } from "node:os";

const root=mkdtempSync(join(tmpdir(),"piora-transfer-api-"));
process.env.PI_CODING_AGENT_DIR=join(root,"profile");
process.env.PI_DESKTOP_TOKEN=randomUUID();
process.env.PIORA_RUNTIME_PROFILE="normal";
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
const loader=createJiti(import.meta.url,{alias:{"@":resolve(".")}});
const {GET,POST}=await loader.import("../../app/api/studio/route.ts");
const {backupRestoreJournalPath}=await loader.import("../app-backup-state.ts");
const {PI_DESKTOP_TOKEN_HEADER}=await loader.import("../web-auth.ts");
const {maxTransferBytes}=await loader.import("./transfer/contracts.ts");
const uri="http://127.0.0.1/api/studio";
const auth={[PI_DESKTOP_TOKEN_HEADER]:process.env.PI_DESKTOP_TOKEN};
function send(body,suffix="",extra=auth) {
  return POST(new Request(uri+suffix,{method:"POST",headers:{"content-type":"application/json",...extra},body:JSON.stringify(body)}));
}

test("backup metadata and data requests require a desktop grant before any larger body allowance",async()=>{
  for (const headers of [{},{[PI_DESKTOP_TOKEN_HEADER]:randomUUID()}]) {
    const meta=await GET(new Request(uri+"?view=copies",{headers}));
    assert.equal(meta.status,403);
    for (const action of ["copy.export","copy.preview","copy.restore"]) {
      assert.equal((await send({action},"",headers)).status,403);
      const claimed={...headers,"content-length":String(100*1024*1024)};
      assert.equal((await send({action},"?transfer=1",claimed)).status,403);
    }
  }
  const list=await GET(new Request(uri+"?view=copies",{headers:auth}));
  assert.equal(list.status,200);
  assert.deepEqual(await list.json(),[]);
  assert.match(list.headers.get("Cache-Control"),/no-store/);
});

test("large backup request limits do not expand other actions or cross the pending profile restore boundary",async()=>{
  const request={action:"copy.preview",copy:{data:"a".repeat(2*1024*1024)}};
  assert.equal((await send(request)).status,413);
  assert.equal((await send(request,"?upload=1")).status,400);
  assert.equal((await send(request,"?transfer=1")).status,400);
  assert.equal((await send({action:"copy.export"},"?transfer=1")).status,400);
  assert.equal((await send({action:"app.save"},"?transfer=1")).status,400);
  assert.equal((await send({action:"copy.restore"},"?transfer=1",{...auth,"content-length":String(maxTransferBytes+65537)})).status,413);
  const journal=backupRestoreJournalPath();
  assert.ok(!relative(root,journal).startsWith("..") && journal.startsWith(root));
  mkdirSync(dirname(journal),{recursive:true});
  writeFileSync(journal,"{}");
  for (const action of ["copy.export","copy.preview","copy.restore"]) {
    const blocked=await send({action},action==="copy.export"?"":"?transfer=1");
    assert.equal(blocked.status,409);
    assert.match((await blocked.json()).error,/pending restore/);
  }
});
