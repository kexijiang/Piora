import assert from "node:assert/strict";
import test from "node:test";
import { defaultPredictionSettings, validatePredictionSettings, predictionContext, normalizePredictionText } from "./input-prediction.ts";
test("prediction defaults to following the conversation model and validates fixed models and timeout", () => {
 assert.equal(defaultPredictionSettings().enabled,true);
 assert.equal(defaultPredictionSettings().model,null);
 assert.throws(()=>validatePredictionSettings({enabled:true,model:{provider:"",modelId:"a"},timeoutMs:30000}));
 assert.throws(()=>validatePredictionSettings({enabled:true,model:null,timeoutMs:0}));
 assert.equal(validatePredictionSettings({enabled:true,model:{provider:"a",modelId:"b"},timeoutMs:5000}).timeoutMs,5000);
 assert.equal(validatePredictionSettings({ ...defaultPredictionSettings(), enabled: false }).enabled, false);
});

test("existing preferences use the fifty-character default and accept a custom length and prompt", () => {
  const existing = { enabled: true, model: { provider: "fixture", modelId: "small" }, timeoutMs: 5_000 };
  assert.deepEqual(validatePredictionSettings(existing), { ...existing, maxCharacters: 50, prompt: "" });
  assert.equal(defaultPredictionSettings().maxCharacters, 50);
  assert.deepEqual(validatePredictionSettings({ ...existing, maxCharacters: 30, prompt: "  Ask a short question.  " }),
    { ...existing, maxCharacters: 30, prompt: "Ask a short question." });
  for (const value of [0, 1.5, 51, 1_001, "50", null]) {
    assert.throws(() => validatePredictionSettings({ ...existing, maxCharacters: value }), /Invalid prediction length/);
  }
  assert.throws(() => validatePredictionSettings({ ...existing, prompt: "字".repeat(1_001) }), /Invalid prediction prompt/);
});
test("prediction keeps history and tool results but omits media bytes", () => {
 const context=predictionContext([{role:"user",content:"old request"},{role:"toolResult",content:[{type:"text",text:"tool output"},{type:"image",data:"base64"}]}]);
 assert.match(context,/old request/);assert.match(context,/tool output/);assert.doesNotMatch(context,/base64/);
});

test("prediction includes an exact-fit exchange with JSON escaping and excludes oversized messages whole", () => {
  const user = { role: "user", content: '"\n' };
  const assistant = { role: "assistant", content: "" };
  assistant.content = "字".repeat(160_000 - JSON.stringify([user, assistant]).length);
  const exact = JSON.stringify([user, assistant]);
  assert.equal(exact.length, 160_000);
  assert.equal(predictionContext([{ role: "user", content: "old" }, user, { ...assistant, usage: "hidden" }]), exact);
  assert.equal(predictionContext([user, { ...assistant, content: assistant.content + "!" }]), null);
});

test("a 283132-character history keeps a suffix of whole messages for prediction", () => {
  const history = Array.from({ length: 130 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: [{ type: "text", text: `message ${index} ` + "x".repeat(2000) }],
  }));
  history[0].content[0].text += "x".repeat(283_132 - JSON.stringify(history).length);
  assert.equal(JSON.stringify(history).length, 283_132);
  const snapshot = predictionContext(history);
  assert.ok(snapshot && snapshot.length <= 160_000);
  const retained = JSON.parse(snapshot);
  assert.ok(retained.length >= 2 && retained.length < history.length);
  assert.deepEqual(retained, history.slice(-retained.length));
  assert.ok(JSON.stringify(history.slice(-retained.length - 1)).length > 160_000);
  assert.equal(predictionContext(history), snapshot, "the stale-source recheck sees the same context");
});

test("prediction output is bounded and cannot turn into a composer command", () => {
  assert.equal(normalizePredictionText("  Please continue.  "), "Please continue.");
  assert.equal(normalizePredictionText(" /side something"), "");
  assert.equal(normalizePredictionText(" !echo example"), "");
  assert.equal(normalizePredictionText("字".repeat(1_001)), "字".repeat(50));
  assert.equal(normalizePredictionText("📌".repeat(1_001), 1_000), "📌".repeat(50));
  assert.equal(normalizePredictionText("字".repeat(49) + "👩🏽‍💻尾"), "字".repeat(49) + "👩🏽‍💻");
  assert.equal(normalizePredictionText("👩🏽‍💻e\u0301字", 2), "👩🏽‍💻e\u0301");
});
