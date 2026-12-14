import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const { DialogQueue } = await createJiti(import.meta.url).import("./dialog-queue.ts");
const approval = id => ({ type: "extension_ui_request", method: "confirm", id, toolApproval: true, title: "shell", message: "same" });
const question = (id, expiresAt) => ({ type: "extension_ui_request", method: "request_user_input", id, title: "Q", questions: [], expiresAt });
const close = id => ({ type: "extension_ui_request", method: "close", id, reason: "answered" });
const update = (id, values) => ({ type: "extension_ui_request", method: "request_user_input_state", id, paused: false, snoozed: false, ...values });

function fixture() {
  const cleared = [];
  const queue = new DialogQueue((sid, id) => cleared.push([sid, id]));
  const head = () => queue.snapshot().dialog;
  const emit = event => queue.receive(event, "sid");
  return { queue, emit, head, cleared };
}

test("a first chat snapshot is atomic, keeps drafts on replay and cannot revive settled requests", async () => {
  const { queue, emit, head, cleared } = fixture();
  const changes = [];
  queue.subscribe(() => changes.push(head()?.responseState.more));
  const questions = [approval("one"), question("two")];
  queue.seed("sid", questions);
  assert.deepEqual(changes, [1], "never flash the first action with a partial count");
  const received = Promise.withResolvers();
  const pending = queue.reply("sid", head(), () => received.promise);
  queue.seed("sid", [approval("stale")]);
  queue.reconcile(["one", "two"], "sid");
  questions.forEach(emit);
  assert.equal(head().id, "one");
  assert.equal(head().responseState.delivery, "sending");
  assert.deepEqual(cleared, []);
  received.resolve({ status: "answered" });
  assert.equal(await pending, "answered");
  assert.equal(head().id, "two");
  emit(close("two"));
  assert.deepEqual(cleared, [["sid", "two"]]);
  queue.seed("sid", questions);
  queue.seed("another", [approval("other")]);
  assert.equal(head(), null);
  queue.reset();
  queue.seed("another", [approval("other")]);
  assert.equal(head().id, "other");
});

test("request identity, replay, hidden close and hidden timer state survive a stream reconnect", () => {
  const { queue, emit, head, cleared } = fixture();
  const q = question("b", Date.now()+5000);
  emit(approval("a"));
  emit(q);
  emit(approval("c"));
  emit(approval("a"));
  assert.equal(head().id,"a");
  assert.equal(head().responseState.more,2);
  emit(close("c"));
  emit(update("b",{ paused:true }));
  assert.equal(head().responseState.more,1);
  assert.equal(queue.snapshot().deadline,undefined);
  queue.reconcile(["b"],"sid");
  assert.equal(head().id,"b");
  assert.equal(head().paused,true);
  emit(approval("a"));
  emit(approval("c"));
  assert.equal(head().responseState.more,0,"a delayed replay cannot restore closed approvals");
  assert.deepEqual(cleared,[]);
  queue.reconcile([],"sid");
  assert.equal(head(),null);
  assert.deepEqual(cleared,[["sid","b"]]);
});

test("a missing older request holds its position while reconnect replays the queue", () => {
  const { queue, emit, head } = fixture();
  emit(approval("newer"));
  queue.reconcile(undefined,"sid");
  assert.equal(head().id,"newer");
  queue.reconcile(["older","newer"],"sid");
  assert.equal(head(),null);
  emit(approval("older"));
  assert.equal(head().id,"older");
  assert.equal(head().responseState.more,1);
  emit(close("older"));
  assert.equal(head().id,"newer");
  emit(approval("newer"));
  assert.equal(head().responseState.more,0);
});

test("local expiry cannot submit a choice and a race with pause can restore the same draft", async t => {
  const { queue, emit, head, cleared } = fixture();
  t.mock.method(Date,"now",()=>100);
  emit(question("a",110));
  emit(question("b",105));
  emit(approval("c"));
  assert.equal(queue.snapshot().deadline,105);
  Date.now.mock.mockImplementation(()=>106);
  queue.tick();
  assert.equal(head().responseState.more,1);
  assert.equal(queue.snapshot().deadline,110);
  const first = head();
  Date.now.mock.mockImplementation(()=>110);
  let sent = false;
  await queue.reply("sid",first,async()=>{sent=true;});
  assert.equal(sent,false);
  assert.equal(head().id,"c");
  emit(update("a",{snoozed:true}));
  assert.equal(head().id,"a");
  assert.deepEqual(cleared,[]);
  emit(close("a"));
  emit(close("b"));
  assert.equal(head().id,"c");
  assert.deepEqual(cleared,[["sid","a"],["sid","b"]]);
});

test("an interrupted reply keeps the current draft and the same item can be retried once explicitly", async () => {
  const { queue, emit, head, cleared } = fixture();
  const q = question("a");
  emit(q);
  const first = head();
  let calls=0;
  const pending=Promise.withResolvers();
  const sending=queue.reply("sid",first,()=>{calls++;return pending.promise;});
  const count=async()=>{calls++;return {status:"answered"};};
  assert.equal(head().responseState.delivery,"sending");
  await queue.reply("sid",first,count);
  await queue.reply("sid",head(),count);
  emit(approval("b"));
  emit(q);
  queue.reconcile(["a","b"],"sid");
  assert.equal(head().responseState.delivery,"sending");
  assert.equal(calls,1);
  pending.reject(new Error("disconnect"));
  await sending;
  assert.equal(head().responseState.delivery,"unconfirmed");
  assert.deepEqual(cleared,[]);
  await queue.reply("sid",head(),async()=>null);
  assert.equal(head().responseState.delivery,"unconfirmed","invalid HTTP 200 is not an acknowledgement");
  assert.equal(await queue.reply("sid",head(),count),"answered");
  assert.equal(head().id,"b");
  assert.equal(calls,2);
  assert.deepEqual(cleared,[["sid","a"]]);
  emit(close("a"));
  assert.equal(head().id,"b");
});

test("a server close can beat the HTTP reply and must never unlock or overwrite another pending decision", async () => {
  const { queue, emit, head } = fixture();
  emit(approval("a"));emit(approval("b"));
  const first=Promise.withResolvers();
  const second=Promise.withResolvers();
  const posting=queue.reply("sid",head(),()=>first.promise);
  emit(close("a"));
  const next=queue.reply("sid",head(),()=>second.promise);
  first.reject(new Error("late failure"));
  await posting;
  assert.equal(head().id,"b");
  assert.equal(head().responseState.delivery,"sending");
  second.resolve({status:"unavailable"});
  assert.equal(await next,"unavailable");
  assert.equal(head(),null);
});

test("request ownership, late completion and teardown never transfer an answer or draft to a new chat", async () => {
  const { queue, emit, head, cleared } = fixture();
  let changes=0;
  const stop=queue.subscribe(()=>changes++);
  emit(question("a"));
  let calls=0;
  const earlier=head();
  await queue.reply("different",earlier,async()=>{calls++;});
  assert.equal(calls,0);
  const send=Promise.withResolvers();
  const previous=queue.reply("sid",earlier,()=>send.promise);
  queue.receive(question("a"),"different");
  const current=head();
  await queue.reply("different",earlier,async()=>{calls++;});
  assert.equal(calls,0);
  send.resolve({status:"answered"});
  await previous;
  assert.equal(head(),current);
  assert.deepEqual(cleared,[]);
  stop();
  const before=changes;
  assert.equal(await queue.reply("different",head(),async()=>({status:"expired"})),"expired");
  assert.deepEqual(cleared,[["different","a"]]);
  queue.reset();
  emit(approval("a"));
  assert.equal(head().id,"a");
  assert.equal(changes,before);
});
