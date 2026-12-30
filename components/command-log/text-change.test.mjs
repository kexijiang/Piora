import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { commandLogChange } from "./text-change.ts";

test("streamed log appends only parse the suffix and keep the reader's selection", () => {
  const previous = "fixed row\r\n".repeat(100_000);
  const state = EditorState.create({ doc: previous, selection: { anchor: 63, head: 107 } });
  const inspected = [];
  const changes = commandLogChange({
    doc: state.doc,
    toText(value) { inspected.push(value); return state.toText(value); },
  }, previous, previous + "任务完成 🎯\r\n");
  assert.deepEqual(inspected, ["任务完成 🎯\r\n"]);
  assert.equal(changes.from, state.doc.length);
  assert.equal(changes.to, state.doc.length);
  const next = state.update({ changes }).state;
  assert.ok(next.selection.eq(state.selection));
  assert.equal(next.doc.sliceString(state.doc.length), "任务完成 🎯\n");
  assert.equal(next.doc.length, changes.from + changes.insert.length);
});

test("rolling windows keep selected lines and only parse the removed prefix and added suffix", () => {
  const prefix = "build #1\r\nfirst row\r\n";
  const shared = "check item 🚀\r\n".repeat(500);
  const suffix = "build #2\r\n";
  const previous = prefix + shared;
  const state = EditorState.create({ doc: previous, selection: { anchor: 121, head: 139 } });
  const inspected = [];
  const changes = commandLogChange({
    doc: state.doc,
    toText(value) { inspected.push(value); return state.toText(value); },
  }, previous, shared + suffix);
  assert.deepEqual(inspected.sort(), [prefix, suffix].sort());
  const next = state.update({ changes }).state;
  assert.equal(next.selection.main.from, 121 - state.toText(prefix).length);
  assert.equal(next.sliceDoc(next.selection.main.from, next.selection.main.to), state.sliceDoc(121, 139));
  assert.ok(next.doc.eq(state.toText(shared + suffix)));
});

test("rolling prefixes split across CRLF and arbitrary UTF-16 cuts produce the exact snapshot", () => {
  let seed = 256;
  const pick = n => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) % n;
  const sample = n => Array.from({ length: n }, () => ["中", "🐾", "\n", "\r", "\r\n", "X", " ", "a"][pick(8)]).join("");
  let previous = "foo\r\n" + sample(1500) + "\r";
  let state = EditorState.create({ doc: previous });
  for (let i = 0; i < 250; i++) {
    const output = i === 0 ? previous.slice(4) + "\n" : previous.slice(pick(80)) + (i % 10 ? sample(pick(90)) : "");
    const changes = commandLogChange(state, previous, output);
    if (changes) state = state.update({ changes }).state;
    assert.ok(state.doc.eq(state.toText(output)), "rotation " + i);
    previous = output;
  }
});

test("split line endings, replacements, rotations and truncation match a freshly opened log", () => {
  let state = EditorState.create(), previous = "";
  for (const output of [
    "a\r", "a\r\n", "a\r\n甲", "a\r\n甲\r", "a\r\n甲\r\n乙", "a\n甲\n乙",
    "a\n甲\n乙", "a\n丙\n乙", "a\n丙\n乙\r", "a\n丙\n乙\r\r\n末", "末", "", "start", "started", "start", "",
  ]) {
    const change = commandLogChange(state, previous, output);
    if (change) state = state.update({ changes: change }).state;
    else assert.ok(state.doc.eq(state.toText(output)));
    assert.ok(state.doc.eq(EditorState.create({ doc: output }).doc), JSON.stringify({ previous, output }));
    previous = output;
  }
});
