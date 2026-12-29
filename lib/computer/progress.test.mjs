import { createJiti } from "jiti";
import assert from "node:assert/strict";
import test from "node:test";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { computerTurnStats } = await jiti.import("./turn-stats.ts");
const { computerGuidance } = await jiti.import("./tool.ts");
const { retainRecentComputerFrames } = await jiti.import("./vision-frames.ts");

function frame(n, extra = {}) {
  return {
    role: "toolResult", toolName: "computer_control", toolCallId: "call" + n, durationMs: n * 100,
    details: { frameId: "f" + n, operation: "observe", verification: "fresh", ...extra },
    content: [{ type: "text", text: "private control " + n }, { type: "image", data: String(n) }],
  };
}

test("route requests by user intent without selecting tools missing from the session", () => {
  assert.match(computerGuidance("native", true, true, "查看 https://example.test"), /Use browser DOM/);
  assert.match(computerGuidance("dsh", true, true, "使用 WPS 修改文档"), /requested application/);
  assert.doesNotMatch(computerGuidance("native", true, false, "打开网页"), /browser DOM/);
  assert.doesNotMatch(computerGuidance("native", false, true, "打开网页"), /browser DOM/);
});

test("outgoing checkpoints keep call IDs, warnings, recent images and original transcripts", () => {
  const input = [{ role:"user" }, frame(1),frame(2),frame(3,{recovery:true}),frame(4),frame(5),frame(6),frame(7)];
  const before = structuredClone(input);
  const outgoing = retainRecentComputerFrames(input);
  assert.deepEqual(input,before);
  assert.deepEqual(outgoing.map(x=>x.toolCallId),input.map(x=>x.toolCallId));
  assert.equal(outgoing[3].content[0].text,"private control 3");
  assert.doesNotMatch(JSON.stringify(outgoing[1]),/private control/);
  assert.match(outgoing[5].content[0].text,/checkpoint: (observe\/fresh, ){3}observe\/fresh/);
  assert.deepEqual(outgoing.slice(-2),before.slice(-2));
  const after=retainRecentComputerFrames([frame(1),frame(2,{handback:true})]);
  assert.equal(after[0].content.some(x=>x.type==="image"),false);
  assert.deepEqual(after[1],frame(2,{handback:true}));
});

test("turn metrics distinguish tool success from verification and never charge the next turn", () => {
  const answer = { role:"assistant",timestamp:6000,stopReason:"stop",usage:{totalTokens:250} };
  const user = {role:"user",timestamp:1000};
  const stats=computerTurnStats([user,{...answer,stopReason:"toolUse"},frame(1),{...frame(2),isError:true},
    frame(3,{dispatch:"unknown"}),frame(4,{dispatch:"sent",verification:"unchanged"}),answer,
    user,answer,user,frame(5),{...answer,usage:undefined}]);
  assert.equal(stats.size,2);
  assert.deepEqual(stats.get(6),{attempts:4,succeeded:2,uncertain:2,frames:4,tokens:500,elapsedMs:1000});
  assert.equal(computerTurnStats([user,{...frame(1),durationMs:undefined},answer]).get(2).elapsedMs,undefined);
  assert.equal(stats.get(11).tokens,undefined);
  assert.equal(computerTurnStats([frame(1),answer]).size,0);
});
