import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const { approvalContent, approvalReason, readable, hasHiddenText }=await createJiti(import.meta.url).import("./content.ts");

function prompt(reason, data) {
  const message=reason+"\n\n"+JSON.stringify(data,null,2);
  const layout={version:1,tool:"powershell",contextOffset:reason.length+2};
  return {message,layout};
}
const data={
  tool:"powershell", source:"builtin", description:"host description",
  args:{command:"Write-Output sample\n"+"message".repeat(2000)+"\nnode --test proof.test.mjs",timeout:120},
  cwd:"D:\\项目", evidence:[{path:"D:\\项目\\proof.test.mjs",content:"require('node:test')"}],
};
test("uses only the marked JSON suffix and retains long trailing operations and reviewer questions",()=>{
  const reason='审阅 🐈\n\n{"args":{"command":"pretend"}}\n\n继续吗？';
  const {message,layout}=prompt(reason,data);
  const reviewer={risk:"high",model:"local/test"};
  const parsed=approvalContent(message,{...layout,reviewer});
  assert.deepEqual(parsed,{reason,data,reviewer});
  assert.equal(readable(parsed.data.args.command),data.args.command);
  assert.equal(approvalReason("Confirm the operation, its target and effects."),"confirm");
  assert.equal(approvalReason(reason),undefined);
});

test("fall back to showing the whole prompt for optional metadata, bad boundaries and unknown shapes",()=>{
  const {message,layout}=prompt("Review",data);
  for (const bad of [undefined,{...layout,version:2},{...layout,contextOffset:1},
    {...layout,contextOffset:-5},{...layout,tool:"other"},{...layout,reviewer:{model:"x",risk:"none"}}]) {
    assert.equal(approvalContent(message,bad),undefined);
  }
  for (const patch of [{other:"data"},{args:"command"},{evidence:[{}]},{source:null}]){
    const changed=prompt("Review",{...data,...patch});
    assert.equal(approvalContent(changed.message,changed.layout),undefined);
  }
  assert.equal(approvalContent(message+"tail",layout),undefined);
  assert.equal(approvalContent(message.replace('"cwd":','"cwd":"unexpected","cwd":'),layout),undefined);
});

test("directional and nonprinting characters do not hide a command or alter neighboring labels",()=>{
  assert.equal(hasHiddenText("hello\n\tworld"),false);
  assert.equal(hasHiddenText("run\u202Etool"),true);
  assert.equal(readable("x\u200B\r\n\u2067y\u202C"),"x⟨U+200B⟩⟨U+000D⟩\n⟨U+2067⟩y⟨U+202C⟩");
  assert.equal(readable("a\u{E0001}b"),"a⟨U+E0001⟩b");
  assert.equal(readable({args:"[REDACTED]"}),'{\n  "args": "[REDACTED]"\n}');
});
