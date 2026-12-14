import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { prepareDefinition, inspectDefinition, visibleDefinition } = await jiti.import("./sharing/definition.ts");
const { parseSpec, parsePortable, parseInputs } = await jiti.import("./validation.ts");

const original = {
  title: "个人审校", description: "D:\\private\\text.docx",
  icon: "pen", injected: { sources: ["private-source"], model: "private-model" },
  fields: [
    { name: "作品", kind: "text", initial: "北岸", hint: "📖 a@studio.invalid", required: true },
    { name: "状态", kind: "choice", choices: ["在写", "校对"], initial: "在写", hint: "底稿" },
    { name: "单价", kind: "number", total: false, initial: "0" },
    { name: "令牌", kind: "text", initial: "local-value" },
  ],
  steps: [
    { kind: "agent", text: "检查{{作品}}", title: "检查", role: "审校", checks: ["node --test"] },
    { kind: "report", title: "小结", when: { slot: "状态", op: "eq", value: "校对" }, text: "{{@1}}" },
  ],
};
const options = { title: "审校程序", defaults: ["单价", "missing"], mode: "share" };

test("a sharing copy drops private text and restores only a specifically selected value, including zero", () => {
  const before = structuredClone(original);
  const { spec, content, review } = prepareDefinition(original, options);
  assert.deepEqual(original, before);
  assert.deepEqual(spec, parsePortable(JSON.parse(content)));
  assert.equal(JSON.parse(content).version, 2, "required check semantics are retained");
  assert.equal(spec.title, "审校程序");
  assert.equal(spec.description, "");
  assert.deepEqual(spec.fields.map(field => field.initial), [undefined, undefined, "0", undefined]);
  assert.deepEqual(spec.fields[1].choices, ["在写", "校对"]);
  assert.equal(spec.fields[2].total, false);
  assert.deepEqual(spec.steps, original.steps);
  assert.equal(review.hints, 0);
  assert.equal(review.defaults, 1);
  assert.deepEqual(review.alerts, []);
  assert.deepEqual(review.effects, ["agent", "checks"]);
  assert.doesNotMatch(content, /个人审校|private|底稿|📖|北岸|local-value|studio\.invalid/);
  assert.throws(() => parseInputs(spec.fields, {}), /required/);
  assert.deepEqual(parseInputs(spec.fields, { 作品: "新书" }), { 作品: "新书", 状态: "", 单价: "0", 令牌: "" });
  assert.throws(() => prepareDefinition(original, { ...options, title: " " }));
});

test("the full definition passes through the normal allowlist, with review locations free of excerpts", () => {
  const { content, spec, review } = prepareDefinition(original, { ...options, mode: "original" });
  assert.deepEqual(spec, parseSpec(original));
  assert.equal(review.defaults, 4);
  assert.equal(review.hints, 2);
  assert.deepEqual(review.alerts, [
    { area: "title", index: 0, signals: ["path"] },
    { area: "field", index: 0, signals: ["contact"] },
    { area: "field", index: 3, signals: ["key"] },
  ]);
  assert.doesNotMatch(JSON.stringify(review), /D:|studio\.invalid|令牌|local-value/);
  assert.doesNotMatch(content, /injected|private-model|private-source/);
  assert.match(content, /北岸/);
  assert.deepEqual(JSON.parse(content).spec, spec);
});

test("retained literals, options, file conditions and checks are reviewed after stripping defaults", () => {
  const spec = parseSpec({
    ...original,
    fields: [...original.fields, { name: "链接", kind: "choice", choices: ["https://studio.invalid/path", "其他"] }],
    steps: [
      { kind: "prompt", title: "提问", text: "{{@rows}}" },
      { kind: "check", title: "文档", text: "file.txt", contains: "password=fiction" },
      { kind: "search", title: "检查", text: "{{作品}}", when: { slot: "作品", op: "eq", value: "/Users/alice/test" } },
      { kind: "harmony", title: "手机", text: "" },
      { kind: "record", title: "登记", text: "收件人 13900000000" },
    ],
  });
  const { content, review } = prepareDefinition(spec, options);
  assert.equal(JSON.parse(content).version, 3);
  assert.deepEqual(review.effects, ["prompt", "check", "search", "harmony", "record", "rows"]);
  assert.deepEqual(review.alerts, [
    { area: "field", index: 4, signals: ["link"] },
    { area: "step", index: 1, signals: ["key"] },
    { area: "step", index: 2, signals: ["path"] },
    { area: "step", index: 4, signals: ["contact"] },
  ]);
  assert.equal(JSON.parse(content).spec.steps[2].when.value, "/Users/alice/test");
  assert.equal(inspectDefinition(parseSpec(original)).alerts.length, 3);
});

test("escaped direction controls are visible and round trip; the normal emoji joiner stays intact", () => {
  const spec = parseSpec({ ...original, description: "",
    fields: [], steps: [{ kind: "text", title: "例", text: "a\u202eb\u2066c\u200b 🧑‍💻 \\u202e" }] });
  const file = visibleDefinition(spec);
  assert.deepEqual(inspectDefinition(spec).alerts, [{ area: "step", index: 0, signals: ["direction"] }]);
  assert.doesNotMatch(file, /[\u202e\u2066\u200b]/u);
  assert.match(file, /a\\u202eb\\u2066c\\u200b 🧑‍💻/);
  assert.deepEqual(parsePortable(JSON.parse(file)), spec);
});
