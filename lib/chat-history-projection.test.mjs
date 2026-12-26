import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url);
const { prepareChatHistory, projectChatHistoryTail } = await jiti.import('./chat-history-projection.ts');
const { buildCompactChatHistoryRows } = await jiti.import('./compact-chat-history.ts');
const { insertCommandHistoryRows, layoutChatResponseRows } = await jiti.import('./chat-history.ts');
const { insertModelChangeRows } = await jiti.import('./model-change-notices.ts');
const text = text => ({ type: 'text', text });
const user = (content, timestamp) => ({ role: 'user', content, timestamp });
const assistant = (content, timestamp = 20) => ({ role: 'assistant', content, timestamp });
const call = id => ({ type: 'toolCall', toolName: 'bash', toolCallId: id, input: { command: 'echo ok' } });

test("live screenshots, mixed provider formats and paged media stay visible once without dumping raw bytes", async () => {
  const { toolResultImages, summarizeDiagnosticImage } = await jiti.import("./message-images.ts");
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const nested = { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
  const dataUrl = { type: "image", source: { type: "url", url: "data:image/png;base64,YWJj" } };
  const lazy = { type: "image", source: { type: "url", url: "/api/sessions/s/entries/r/media?block=1" }, mimeType: image.mimeType, bytes: 3 };
  const message = { role: "toolResult", toolName: "read", toolCallId: "screen", content: [text("Read"), image, nested, dataUrl, lazy] };
  assert.deepEqual(toolResultImages(message), [image, lazy]);
  const saved = [user("View screenshot"), assistant([{ ...call("screen"), toolName: "read" }])];
  const history = prepareChatHistory(saved, ["u", "a"], new Map([["compact-process:u", false]]), true, false, [], []);
  const projected = projectChatHistoryTail(history, message, true);
  assert.deepEqual(projected.liveRows.find(row => row.compactProcess).compactProcess.images, [image, lazy]);
  assert.equal(projected.liveRows.some(row => row.message?.role === "toolResult"), false);
  const json = JSON.stringify([...message.content, { ...lazy, data: image.data }], summarizeDiagnosticImage);
  assert.doesNotMatch(json, /YWJj/);
  for (const item of JSON.parse(json).slice(1)) {
    assert.equal(item.mimeType, "image/png");
    assert.equal(item.bytes, 3);
  }
});

test('browser previews are one virtual row per delivered turn, independent of folding and original anchors', () => {
  const action = (id, name = "open") => ({ ...call(id), toolName: "browser", input: { action: name } });
  const result = (id, extra = {}) => ({ role: "toolResult", toolName: "browser", toolCallId: id, content: [],
    details: { browserPreview: { v: 1, action: "open" } }, ...extra });
  const prompt = { ...user("browse"), clientPromptId: "delivered" };
  const pending = { ...user("later"), clientPromptId: "later", sendUnconfirmed: true };
  const transcript = [prompt, assistant([action("a")]), result("a"), assistant([action("b", "scroll")])];
  const project = (messages, busy, live = null, open = false, direct = false) => {
    const ids = messages.map((_, i) => String(i));
    const base = prepareChatHistory(messages, ids, new Map([["compact-process:0", open]]), true, direct, [], []);
    return projectChatHistoryTail(base, live, busy);
  };
  const cards = projection => [...projection.rows].filter(row => row.browserPreview);
  const busy = project(transcript, true);
  assert.equal(cards(busy).length, 1);
  assert.equal(cards(busy)[0].browserPreview.active, true);
  assert.equal(cards(busy)[0].browserPreview.toolCallId, "a");
  assert.equal(cards(busy)[0].key, "browser-preview:delivered");
  assert.equal(busy.entryRows.get("1"), "compact-process:0");
  assert.equal([...busy.rows].find(row => row.compactProcess).compactProcess.count, 2);
  assert.deepEqual([...busy.rows].map(row => row.key), ["message:0", "compact-process:0", "browser-preview:delivered"]);
  assert.equal(cards(busy)[0].index, 3);
  assert.equal(cards(project([...transcript, pending], true))[0].browserPreview.active, true);
  const thinking = { type: "thinking", thinking: "Inspect the latest page" };
  const other = { ...call("other"), toolName: "fetch_url" };
  const mixed = [...transcript.slice(0, 3), assistant([thinking, action("b"), other])];
  const keys = messages => [...project(messages, true, null, true).rows].map(row => row.key);
  assert.deepEqual(keys(mixed), ["message:0", "compact-process:0", "message:1:0", "message:3:0",
    "message:3:1", "browser-preview:delivered", "message:3:2"]);
  assert.equal(cards(project([prompt, assistant([other, action("a")])], true))[0].browserPreview.firstStepKey, "message:1:1");
  const unrelated = [...transcript, result("b"), assistant([thinking, action("login", "wait_for_user")])];
  assert.equal(cards(project(unrelated, true))[0].index, 3, "handoff and later reasoning cannot claim the preview");
  assert.equal(cards(project(transcript.slice(0, 3), true, mixed[3]))[0].index, 1, "ignore uncommitted tool calls");
  const complete = [...transcript, result("b"), assistant([text("done")])];
  for (const direct of [true, false]) {
    const opened = project(complete, false, null, true, direct);
    const [card] = cards(opened);
    assert.equal(card.key, cards(busy)[0].key);
    assert.equal(card.browserPreview.steps, 2);
    assert.equal(card.browserPreview.active, false);
    assert.equal(card.browserPreview.incomplete, false);
    assert.equal(opened.entryRows.get("1"), card.browserPreview.firstStepKey);
    assert.deepEqual([...opened.rows].slice(-3).map(row => row.key), ["message:3:0", "browser-preview:delivered", "message:5:0"]);
    assert.equal([...opened.rows].filter(row => row.secondary).length, 2);
  }
  const later = project([...transcript, user("next"), assistant([action("c")])], true, result("b", { isError: true }));
  assert.deepEqual(cards(later).map(row => [row.browserPreview.active, row.browserPreview.steps, row.browserPreview.failed]),
    [[false, 2, true], [true, 0, false]]);
  assert.equal(cards(project(transcript, false))[0].browserPreview.incomplete, true);
  assert.deepEqual(cards(project([prompt], true, assistant([action("uncommitted")]))), []);
  assert.deepEqual(cards(project([prompt, assistant([action("login", "wait_for_user")])], true)), []);
  for (const details of [{}, { browserPreview: { v: 2, action: "open" } }, { browserPreview: { v: 1 } },
    { browserPreview: { v: 1, action: "wait_for_user" } }, { browserPreview: { v: 1, action: "https://private" } }]) {
    assert.deepEqual(cards(project([prompt, assistant([action("legacy")]), result("legacy", { details })], false)), []);
  }
});

test('failed replies retain their own original prompt identity and attachments for retry', () => {
  const failure = { ...assistant([]), stopReason: 'error', errorMessage: 'timeout' };
  const first = { ...user('same question'), clientPromptId: 'first', recoveryDraft: { files: [{ name: 'first.txt', text: 'full content' }] } };
  const second = { ...user('same question'), clientPromptId: 'second', content: [text('same question'), { type: 'image', data: 'YWJj', mimeType: 'image/png' }] };
  const saved = [failure, first, assistant([call('one')]), failure, second, failure];
  const ids = ['orphan', 'first-entry', 'tool', 'first-error', 'second-entry', 'second-error'];
  const { retryPrompts } = prepareChatHistory(saved, ids, new Map(), false, false, [], []).metadata;
  assert.equal(retryPrompts.has(0), false, 'orphan replies cannot retry an unrelated prompt');
  assert.equal(retryPrompts.has(2), false, 'successful and tool replies get no failure retry');
  assert.equal(retryPrompts.get(3).message, first);
  assert.equal(retryPrompts.get(3).entryId, 'first-entry');
  assert.equal(retryPrompts.get(5).message, second);
  assert.equal(retryPrompts.get(5).entryId, 'second-entry');
});

test('incremental projection preserves full projection across live, settled, recovered and edited histories', () => {
  const history = [user('first', 1), assistant([{ type: 'thinking', thinking: 'plan' }, call('a'), text('done')], 2),
    { role: 'toolResult', toolCallId: 'a', content: [text('ok')], timestamp: 3 },
    user('same text', 4), assistant([call('b')], 5), { role: 'custom', customType: 'compaction', content: 'summary', timestamp: 6 },
    { ...user('same text', 7), clientPromptId: 'recovery-one' }, { ...user('same text', 8), clientPromptId: 'recovery-two' }, assistant([text('working')], 9)];
  const histories = [[], history.slice(0, 1), history, history.slice(0, 6), [assistant([text('imported')])], history.filter((_, i) => i !== 3)];
  for (const saved of histories) for (const compact of [true, false]) for (const direct of [true, false]) for (const busy of [true, false]) {
    const ids = saved.map((m, i) => m.clientPromptId ? '' : `entry-${i}`);
    const choices = new Map([['compact-process:entry-0', false], ['compact-process:entry-3', true]]);
    const operations = [{ commandId: 'anchored', acceptedAt: 2, operation: { anchorEntryId: ids[1] } },
      { commandId: 'fallback', acceptedAt: 10, operation: {} }, { commandId: 'pending', acceptedAt: 5 }];
    const notices = [{ id: 'change', afterEntryId: ids[1], from: { provider: 'a', modelId: 'a' }, to: { provider: 'b', modelId: 'b' } }];
    const base = prepareChatHistory(saved, ids, choices, compact, direct, operations, notices);
    for (const live of [null, assistant([{ type: 'thinking', thinking: 'next' }, call('live'), text('growing')]),
      { ...assistant([]), stopReason: 'error', errorMessage: 'failed' }, { role: 'bashExecution', command: 'echo ok', output: 'ok', timestamp: 22 },
      { role: 'toolResult', toolCallId: 'a', content: [text('late failure')], isError: true, timestamp: 23 },
      { role: 'toolResult', toolCallId: 'live', content: [text('live result')], timestamp: 24 }]) {
      const messages = live ? [...saved, live] : saved;
      const expected = buildCompactChatHistoryRows(messages, ids, busy, choices, live ? saved.length : -1, compact, direct);
      expected.rows = insertModelChangeRows(layoutChatResponseRows(insertCommandHistoryRows(expected.rows, messages, ids, operations), messages, busy), ids, notices);
      const actual = projectChatHistoryTail(base, live, busy);
      assert.deepEqual([...actual.rows], expected.rows, JSON.stringify({ count: saved.length, compact, direct, busy, live: live?.role }));
      for (const id of ids) {
        assert.equal(actual.entryRows.get(id), expected.entryRows.get(id));
        assert.equal(actual.entryGroups.get(id), expected.entryGroups.get(id));
      }
    }
  }
});

test('streaming updates never inspect completed turn content and retain their row identities', () => {
  let historicalReads = 0;
  const saved = Array.from({ length: 1000 }, (_, i) => [user(`question-${i}`, i * 3), {
    role: 'assistant', timestamp: i * 3 + 1,
    get content() { historicalReads++; return [text(`answer-${i}`)]; },
  }]).flat();
  saved.push(user('current', 3001));
  const ids = saved.map((_, i) => `id-${i}`);
  const base = prepareChatHistory(saved, ids, new Map(), false, true, [], []);
  historicalReads = 0;
  let first;
  for (let i = 1; i <= 100; i++) {
    const result = projectChatHistoryTail(base, assistant([text('token '.repeat(i))], 3002), true);
    if (!first) first = result;
    assert.equal(result.rows.get(1), first.rows.get(1));
    assert.equal(result.toolResults, first.toolResults);
  }
  assert.equal(historicalReads, 0, 'old content must not be parsed on each streaming update');
});

test('new tool results, history replacement and recovery IDs invalidate the saved projection', () => {
  const saved = [user('old', 1), assistant([call('one')]), { ...user('recover', 3), clientPromptId: 'pending-1' }];
  const ids = ['u', 'a', ''];
  const before = prepareChatHistory(saved, ids, new Map(), true, false, [], []);
  assert.equal(before.rows.find(row => row.compactProcess)?.compactProcess.attention, true);
  const next = [saved[0], saved[1], { role: 'toolResult', toolCallId: 'one', content: [text('ok')] }, saved[2]];
  const after = prepareChatHistory(next, ['u', 'a', 'result', ''], new Map(), true, false, [], []);
  assert.equal(after.rows.find(row => row.compactProcess)?.compactProcess.attention, false);
  assert.ok([...projectChatHistoryTail(after, null, false).rows].some(row => row.key === 'message:pending-1'));
  assert.equal(projectChatHistoryTail(prepareChatHistory([], [], new Map(), false, true, [], []), null, false).rows.length, 0);
});

test("only durable queue receipts explain exactly matching local recovery rows", () => {
  const original = ["paused", "waiting", "local", "other"].map(clientPromptId => ({
    role: "user", content: "same", clientPromptId, sendUnconfirmed: true, sendError: "unknown",
  }));
  const records = original.slice(0, 3).map(({clientPromptId}, index) => ({
    commandId: String(index), idempotencyKey: clientPromptId, status: "queued", queuePaused: index === 0, local: index === 2,
  }));
  const project = records => projectChatHistoryTail(prepareChatHistory(original, [], new Map(), false, false, records, []), null, false).messages;
  const rows = project(records);
  assert.deepEqual(rows.map(m => m.queueDelivery), ["paused", "queued", undefined, undefined]);
  assert.deepEqual(rows.map(m => m.sendError), [undefined, undefined, "unknown", "unknown"]);
  assert.ok(original.every(m => m.sendUnconfirmed && m.sendError === "unknown"));
  assert.equal(project([])[0].sendError, "unknown");
});
