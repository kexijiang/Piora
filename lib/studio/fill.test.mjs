import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { occurrences, parts, compileFill, invalidName, revise } = await jiti.import("./fill/plan.ts");
const { parseInputs, parsePortable, portable } = await jiti.import("./validation.ts");
const { render } = await jiti.import("./template.ts");

function mark(text, literal, name, existing = []) {
  const start = text.indexOf(literal);
  return { name, places: occurrences(text, { start, end: start + literal.length }, existing) };
}

test("a filled example and the original do not enter the draft, definition, or model bindings", () => {
  const text = "《渡口》\n周五交稿。更新《渡口》。";
  const book = mark(text, "渡口", "作品");
  const date = mark(text, "周五", "时间", [book]);
  assert.equal(book.places.length, 2);
  const spec = compileFill(text, [date, book], "  通知  ", "text", "zh-CN");
  assert.deepEqual(spec.fields, [
    { name: "时间", kind: "text", required: true }, { name: "作品", kind: "text", required: true },
  ]);
  assert.deepEqual(spec.steps, [{ kind: "text", title: "套用模板", text: "《{{作品}}》\n{{时间}}交稿。更新《{{作品}}》。" }]);
  assert.equal(spec.title, "通知");
  const inputs = parseInputs(spec.fields, { 作品: "$&{{@rows}}", 时间: "周四" });
  assert.equal(render(spec.steps[0].text, { inputs, started: 1, attempts: [] }, () => assert.fail("read rows")),
    "《$&{{@rows}}》\n周四交稿。更新《$&{{@rows}}》。");
  assert.doesNotMatch(portable(spec), /周四|周五|渡口|@rows|initial|binding/);
  assert.deepEqual(parsePortable(JSON.parse(portable(spec))), spec);
  assert.throws(() => parseInputs(spec.fields, {}), /required/);
  const prompt = compileFill(text, [book], "", "prompt", "en");
  assert.equal(prompt.steps[0].kind, "prompt");
  assert.equal(prompt.title, "My fill-in template");
  assert.match(prompt.steps[0].text, /周五/);
  assert.throws(() => compileFill(text, [book], "", "agent", "en"), /mode/);
});

test("occurrence matching preserves the exact selection, ignores occupied ranges and can be limited to one", () => {
  const text = "aaaaa aa";
  const start = { start: 1, end: 3 };
  const options = occurrences(text, start, []);
  assert.deepEqual(options, [start, { start: 3, end: 5 }, { start: 6, end: 8 }]);
  const blanks = [{ name: "$1", places: [options[0]] }];
  assert.deepEqual(occurrences(text, { start: 2, end: 4 }, blanks), []);
  assert.equal(occurrences(text, { start: 3, end: 5 }, blanks).length, 2);
  assert.deepEqual(parts(text, blanks), [{ text: "a" }, { name: "$1" }, { text: "aa aa" }]);
  assert.equal(compileFill(text, blanks, "", "text", "en").steps[0].text, "a{{$1}}aa aa");
  assert.deepEqual(occurrences(text, { start: 5, end: 6 }, []), []);
  assert.throws(() => compileFill(text, [...blanks, { name: "new", places: [{ start: 0, end: 2 }] }], "", "text", "en"), /selection/);
  assert.throws(() => compileFill("ab", [{ name: "x", places: [{ start: 0, end: 1 }, { start: 1, end: 2 }] }], "", "text", "en"), /selection/);
});

test("grapheme boundaries include emoji and combining marks; a line selection produces a long input", () => {
  const text = "👩‍🔬 👩 👩‍🔬 e\u0301 e";
  assert.deepEqual(occurrences(text, { start: 0, end: 1 }, []), []);
  assert.deepEqual(occurrences(text, { start: 0, end: 2 }, []), []);
  assert.equal(mark(text, "👩‍🔬", "person").places.length, 2);
  assert.deepEqual(mark(text, "e", "letter").places, []);
  const letter = text.lastIndexOf("e");
  assert.equal(occurrences(text, { start: letter, end: letter + 1 }, []).length, 1);
  for (const value of ["a\nb", "x".repeat(501)]) {
    const spec = compileFill(value, [mark(value, value, "Data")], "", "text", "en");
    assert.equal(spec.fields[0].kind, "multiline");
  }
});

test("pasted braces cannot opt into hidden slots or silently add a second use of a field", () => {
  for (const literal of ["{{@rows}}", "{{@event}}", "{{ @date }}", "{{days}}", "{{ X }}"]) {
    const text = literal + " · 100";
    const marked = mark(text, "100", "X");
    assert.throws(() => compileFill(text, [marked], "", "text", "en"), /placeholder/);
    const spec = compileFill(text, [marked, mark(text, literal, "Label")], "", "text", "en");
    assert.equal(spec.steps[0].text, "{{Label}} · {{X}}");
  }
  for (const name of ["", "{", "@last", "a\nb", "constructor", "__proto__", "x".repeat(41)]) {
    assert.equal(invalidName(name, []), "name");
    assert.throws(() => compileFill("x", [mark("x", "x", name)], "", "text", "en"), /name/);
  }
  assert.equal(invalidName(" days ", [{ name: "days" }]), "duplicate");
  assert.throws(() => compileFill("one two", [mark("one two", "one", "x"), mark("one two", "two", "x")], "", "text", "en"), /duplicate/);
});

test("edits follow the caret and never break a marked grapheme or expose a removed value", () => {
  const text = "abc abc";
  const marks = [mark(text, "abc", "field")];
  const check = (next, caret, expected) => {
    const result = revise(text, next, caret, marks);
    if (expected === undefined) assert.equal(result, undefined);
    else assert.equal(compileFill(next, result, "", "text", "en").steps[0].text, expected);
  };
  check("abcabc abc", 3, "abc{{field}} {{field}}");
  check("abcabc abc", 6, "{{field}}abc {{field}}");
  check("abc · abc", 6, "{{field}} · {{field}}");
  check("abcabc", 3, "{{field}}{{field}}");
  check("abc abc!", 8, "{{field}} {{field}}!");
  check("bc abc", 0);
  check("abc ab", 6);
  check("abc\u0301 abc", 4);
  check("axx abc", 3);
  check("abc abc!", 1);
  check("abc xabc", 99);
  check("", 0);
  assert.deepEqual(marks[0].places, [{ start: 0, end: 3 }, { start: 4, end: 7 }]);
});

test("upper bounds reject oversized substitutions without clipping content", () => {
  const many = "a".repeat(129);
  assert.throws(() => compileFill(many, [mark(many, "a", "a")], "", "text", "en"), /placements/);
  assert.throws(() => compileFill("a".repeat(10_001), [], "", "text", "en"), /bounds/);
  const limit = "a" + "b".repeat(9_995);
  assert.equal(compileFill(limit, [mark(limit, "a", "a")], "", "text", "en").steps[0].text.length, 10_000);
  assert.throws(() => compileFill(limit, [mark(limit, "a", "ab")], "", "text", "en"), /size/);
});

test("filling each marked field with its original round trips Unicode and punctuation exactly", () => {
  const words = ["灯塔", "àçç", "👍🏽", "💡", "$(a)", "123", "$&", "12.50%", "e\u0301", "?", "X/Y", "A\nB"];
  for (let offset = 0; offset < words.length; offset++) {
    const sequence = words.slice(offset).concat(words.slice(0, offset));
    const original = sequence.concat(sequence.toReversed()).join(" · ");
    const blanks = [];
    const inputs = {};
    for (const [i, word] of sequence.entries()) {
      const name = "第" + i + "项";
      const blank = mark(original, word, name, blanks);
      assert.equal(blank.places.length, 2);
      blanks.unshift(blank);
      inputs[name] = word;
    }
    const spec = compileFill(original, blanks, "", "text", "zh-CN");
    const filled = render(spec.steps[0].text, { inputs: parseInputs(spec.fields, inputs), started: 1, attempts: [] }, () => []);
    assert.equal(filled, original);
  }
});
