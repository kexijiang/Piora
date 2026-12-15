import { test } from "node:test";
import { createJiti } from "jiti";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const root = mkdtempSync(join(tmpdir(),"studio-files-"));
const jiti = createJiti(import.meta.url);
const { exportRequest, saveStudioExport, selectedDeviceBridge } = await jiti.import("../../desktop/src/studio-io.ts");
const { verifyBridgeSelection } = await jiti.import("./phone/usb.ts");
test.after(() => rmSync(root,{ recursive:true,force:true,maxRetries:5 }));

test("native export accepts text formats only and writes the agreed destination without temp files",async () => {
  const path = join(root,"写作台账.csv");
  const input = exportRequest({ name:"写作台账.csv",text:'\uFEFF"日期","章节"\r\n"周一","渡口"\r\n' });
  assert.throws(() => exportRequest({ name:"bad.cmd",text:"example" }));
  assert.doesNotMatch(exportRequest({ name:"../../../bad.csv",text:"ok" }).name,/[\\/:]/);
  assert.match(exportRequest({ name:"con.md",text:"ok" }).name,/^Piora-/);
  assert.throws(() => exportRequest({ name:"ok.json",text:42 }));
  assert.equal(exportRequest({ name:"校样\u202e审校\u2066🧑‍💻.piora.json",text:"{}" }).name, "校样_审校_🧑‍💻.piora.json");
  await assert.rejects(saveStudioExport(join(root,"bad.cmd"),input));
  await assert.rejects(saveStudioExport("bad.csv",input));
  writeFileSync(path,"old data");
  await saveStudioExport(path,input);
  assert.equal(readFileSync(path,"utf8"),input.text);
  assert.deepEqual(readdirSync(root),["写作台账.csv"]);
});

test("native backup accepts only the armored v1 envelope and drops stray properties",async () => {
  const {lockTransfer,unlockTransfer,maxFileBytes}=await jiti.import("./transfer/envelope.ts");
  const copy={marker:"渡口",apps:[]};
  const key=randomUUID(), name="个人备份.pioradata";
  const text=await lockTransfer(copy,key);
  const file=exportRequest({name,text,password:key,path:"ignored"});
  assert.deepEqual(file,{name,text,extension:"pioradata"});
  for (const bad of [JSON.stringify(copy),text+" ",text.replace("1.","2."),text.slice(0,-1),
    text.slice(0,29)+"="+text.slice(30),"PIORA-STUDIO-1."+"A".repeat(maxFileBytes)]) {
    assert.throws(()=>exportRequest({name,text:bad}),/Invalid encrypted/);
  }
  const path=join(root,name);
  await saveStudioExport(path,file);
  assert.deepEqual(await unlockTransfer(readFileSync(path,"utf8"),key),copy);
  await assert.rejects(saveStudioExport(join(root,"backup.json"),file),/extension/);
});

test("only a matching native selection with unchanged file metadata can authorize the USB bridge",async () => {
  const dir = join(root,"platform-tools");
  mkdirSync(dir);
  const file = join(dir,process.platform === "win32" ? "adb.exe" : "adb");
  const other = join(dir,"other.txt");
  const key = randomUUID();
  writeFileSync(file,"test selection only");
  writeFileSync(other,"fixture text");
  await assert.rejects(selectedDeviceBridge(other,key));
  const selection = await selectedDeviceBridge(file,key);
  // The native dialog and the verifier both use fs.promises.realpath. A
  // Windows short name in TEMP must not survive in the signed selection.
  const physical = realpathSync.native(file);
  assert.equal(selection.path,physical);
  assert.equal(await verifyBridgeSelection(selection,key),physical);
  await assert.rejects(verifyBridgeSelection(selection,randomUUID()));
  await assert.rejects(verifyBridgeSelection({ ...selection,path:other },key));
  await assert.rejects(verifyBridgeSelection({ ...selection,expires:0 },key));
  writeFileSync(file,"updated");
  await assert.rejects(verifyBridgeSelection(selection,key));
});
