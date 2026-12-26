import assert from "node:assert/strict";
import test from "node:test";
import { projectHistoryPayload, rawHistoryImage } from "./read-runtime/history-payload.mjs";
import { userPreview } from "./read-runtime/session-index-records.mjs";
import { normalizeToolCalls } from "./normalize.ts";
import { commandTitle } from "./command-execution.ts";

const project = message => projectHistoryPayload({ id: "entry", type: "message", message }, {
  sessionId: "fixture", revision: "review", deferPayloads: true, deferMedia: true, deferThinking: true,
}).message;
const text = value => ({ type: "text", text: value });
const toolCall = (id, input) => ({ type: "toolCall", toolCallId: id, toolName: "write", input });

test("duplicate tool image formats share a media URL without shifting subsequent block indices", () => {
  const flat = { type: "image", mimeType: "image/png", data: "YWJj" };
  const nested = { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } };
  const content = [text("Screenshot"), flat, nested, { ...flat, data: "ZGVm" }];
  const tool = project({ role: "toolResult", toolCallId: "screen", content });
  assert.equal(tool.content.length, 4);
  assert.match(tool.content[1].source.url, /media\?block=1&/);
  assert.equal(tool.content[1].source.url, tool.content[2].source.url);
  assert.match(tool.content[3].source.url, /media\?block=3&/);
  assert.doesNotMatch(JSON.stringify(tool), /YWJj|ZGVm/);
  assert.match(project({ role: "user", content }).content[2].source.url, /media\?block=2&/);
  const differentMime = project({ role: "toolResult", content: [flat, { ...flat, mimeType: "image/jpeg" }, nested] });
  assert.match(differentMime.content[1].source.url, /media\?block=1&/);
  assert.equal(differentMime.content[0].source.url, differentMime.content[2].source.url);
  assert.equal(nested.source.data, "YWJj");
});

test("inline image URLs stay lazy even above the entry budget and share the first screenshot URL", () => {
  const data = Buffer.alloc(56_000, 55).toString("base64");
  const imageUrl = url => ({ type: "image", source: { type: "url", url } });
  const embedded = imageUrl("data:image/png;base64," + data);
  const remote = imageUrl("https://example.invalid/screenshot.png");
  const result = project({ role: "toolResult", toolCallId: "s", content: [
    text("Screenshot"), embedded, { type: "image", data, mimeType: "image/png" }, remote,
  ] });
  assert.equal(result.deferredContent, undefined);
  assert.equal(result.content[1].bytes, 56_000);
  assert.match(result.content[1].source.url, /media\?block=1&/);
  assert.equal(result.content[1].source.url, result.content[2].source.url);
  assert.deepEqual(result.content[3], remote);
  assert.doesNotMatch(JSON.stringify(result), /base64/);
  assert.deepEqual(rawHistoryImage(embedded), { mimeType: "image/png", data });
  for (const unsupported of [remote, imageUrl("data:text/html;base64,YWJj"), imageUrl("data:image/svg+xml;base64,YWJj"),
    imageUrl("data:image/jpeg;base64,"), imageUrl("data:image/png,abc")]) assert.equal(rawHistoryImage(unsupported), null);
});

test("skill requests survive live normalization, preview limits and deferred history without changing the original", () => {
  const expanded = '<skill name="report" location="C:/report/SKILL.md">\nReferences are relative to C:/report.\n\n'
    + "private instructions".repeat(3000) + "\n</skill>";
  const request = "检查新建项目\n保留原始描述";
  const input = expanded + "\n\n" + request;
  const expected = "/skill:report " + request;
  const image = { type: "image", mimeType: "image/png", data: "AA==" };
  const user = { role: "user", clientPromptId: "p", content: [text(input), image] };
  assert.deepEqual(normalizeToolCalls(user), { ...user, content: [text(expected), image] });
  assert.equal(project(user).content[0].text, expected);
  assert.equal(project(user).deferredContent, undefined);
  assert.equal(userPreview(user, 240), expected);
  assert.equal(user.content[0].text, input);
  assert.equal(project({ role: "user", content: input }).content, expected);
  assert.equal(userPreview({ role: "user", content: expanded }, 120), "/skill:report");
  assert.equal(userPreview({ role: "assistant", content: input }, 120), input.slice(0, 120));
  for (const content of [input.slice(0, 240), "example: " + input, '<skill name="x" location="y">\nexample\n</skill>']) {
    assert.equal(normalizeToolCalls({ role: "user", content }).content, content);
  }
});

test("command titles survive SDK normalization and deferred history without fetching the full script", () => {
  for (const name of ["bash", "powershell"]) {
    const args = { command: "echo " + "x".repeat(5000), description: "检查输出长度" };
    const raw = { role: "assistant", content: [{ type: "toolCall", name, id: "cmd", arguments: args }] };
    const live = normalizeToolCalls(raw).content[0];
    const saved = project(raw).content[0];
    assert.equal(saved.deferredInput, true);
    assert.equal(saved.input.command, args.command.slice(0, 500));
    assert.deepEqual(live.input, args);
    for (const block of [live, saved]) assert.equal(commandTitle(block.input, key => key), args.description);
  }
});

test("historical text and input previews respect UTF-8 and UTF-16 boundaries in both directions", () => {
  const mixed = "a" + "中🌕文".repeat(2_000) + "b";
  const result = project({ role: "toolResult", toolCallId: "x", content: [text(mixed)] });
  const [head, tail] = result.content[0].text.split("\n…\n");
  assert.ok(Buffer.byteLength(head) <= 1500 && Buffer.byteLength(tail) <= 1500);
  assert.ok(mixed.startsWith(head) && mixed.endsWith(tail));
  assert.doesNotMatch(head + tail, /\uFFFD/u);
  const input = project({ role: "assistant", content: [toolCall("x", { path: "kept.md", content: "a" + "😀".repeat(4000) })] }).content[0].input;
  assert.equal(input.path, "kept.md");
  assert.ok(Buffer.byteLength(input.content) <= 240);
  assert.equal(Buffer.from(input.content).toString("utf8"), input.content);
});

test("a long assistant retains ordered tool calls and original thinking and clipped text indices", () => {
  const calls = Array.from({ length: 12 }, (_, index) => toolCall("write-" + index, { path: "file-" + index + ".md", content: "example" }));
  const raw = { role: "assistant", content: [text("始".repeat(15_000)), ...calls, { type: "thinking", thinking: "reason" }, text("终".repeat(15_000))] };
  const bounded = project(raw);
  assert.equal(bounded.deferredAssistantBlocks, true);
  assert.equal(bounded.content.length, raw.content.length);
  assert.deepEqual(bounded.content.slice(1, 13), calls);
  assert.equal(bounded.content[13].deferredBlockIndex, 13);
  assert.equal(bounded.content[0].deferredTextIndex, 0);
  assert.equal(bounded.content[14].deferredTextIndex, 14);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 32 * 1024);
});

test("provider thinking is projected before deferred text receives its canonical position", () => {
  const answer = "完整答复".repeat(5000);
  const raw = {
    role: "assistant",
    reasoning_content: "plan before the answer",
    content: [text(answer), toolCall("real", { path: "exact.md" }), text(answer + "second section")],
  };
  const bounded = project(raw);
  const full = normalizeToolCalls(raw);
  assert.deepEqual(bounded.content.map(block => block.type), ["thinking", "text", "toolCall", "text"]);
  assert.equal(bounded.content[0].deferredBlockIndex, 0);
  assert.equal(bounded.content[0].thinking, "");
  assert.equal(bounded.content[1].deferredTextIndex, 1);
  assert.equal(full.content[bounded.content[1].deferredTextIndex].text, answer);
  assert.equal(full.content[bounded.content[3].deferredTextIndex].text, answer + "second section");
  assert.equal(bounded.content[2].input.path, "exact.md");
  assert.doesNotMatch(JSON.stringify(bounded), /plan before the answer/);
});

test("inline thinking longer than the preview never swallows the assistant's answer", () => {
  const reasoning = "private steps".repeat(1000);
  const answer = "Here is the answer. ".repeat(4000);
  const raw = { role: "assistant", content: [text("<thinking>" + reasoning + "</thinking>" + answer), { type: "thinking", thinking: "later reasoning" }] };
  const bounded = project(raw);
  const full = normalizeToolCalls(raw);
  assert.deepEqual(bounded.content.map(block => block.type), ["thinking", "text", "thinking"]);
  assert.equal(bounded.content[0].deferredBlockIndex, 0);
  assert.equal(bounded.content[2].deferredBlockIndex, 2);
  assert.equal(bounded.content[1].deferredTextIndex, 1);
  assert.ok(bounded.content[1].text.startsWith("Here is the answer."));
  assert.equal(full.content[bounded.content[1].deferredTextIndex].text, answer);
  assert.equal(full.content[bounded.content[2].deferredBlockIndex].thinking, "later reasoning");
  assert.doesNotMatch(JSON.stringify(bounded), /private steps/);
});

test("a block roster beyond the budget defers the whole assistant without duplicating tools across preview rows", () => {
  const calls = Array.from({ length: 500 }, (_, index) => toolCall("many-" + index, { path: "file-" + index + ".md" }));
  const bounded = project({ role: "assistant", content: [text("answer"), ...calls] });
  assert.equal(bounded.deferredContent, true);
  assert.equal(bounded.deferredAssistantBlocks, undefined);
  assert.deepEqual(bounded.content, [text("answer")]);
});
