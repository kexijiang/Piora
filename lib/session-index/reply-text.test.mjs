import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const { needsReplyText, readReplyText, withReplyText } = await createJiti(import.meta.url).import("./reply-text.ts");
const preview={role:"assistant",deferredContent:true,deferredEntryId:"answer-9",deferredAssistantBlocks:true,content:[
  {type:"thinking",thinking:"",deferred:true,deferredBlockIndex:0},
  {type:"text",text:"在此",deferredTextIndex:2},
  {type:"text",text:"尾声"},
]};
const payload={texts:[{index:1,text:"不重复更早的文字"},{index:2,text:"在此展开完整的文字"}],hasTools:false};

test("automatic reading replaces clipped blocks at the original normalized index only",async()=>{
  assert.ok(needsReplyText(preview));
  const full=withReplyText(preview,payload);
  assert.equal(full.deferredContent,false);
  assert.equal(full.content[0],preview.content[0]);
  assert.deepEqual(full.content[1],{...preview.content[1],text:"在此展开完整的文字"});
  assert.equal(full.content[2],preview.content[2]);
  assert.equal(await readReplyText(undefined,full),"在此展开完整的文字\n尾声");
  assert.equal(preview.content[1].text,"在此");
  assert.ok(!needsReplyText({...preview,content:[preview.content[0]]}));
  assert.ok(!needsReplyText({...preview,deferredAssistantBlocks:false}));
});

test("never save an incomplete, mismatched, or tool-bearing reply as the answer",async()=>{
  for (const result of [
    {...payload,hasTools:true},{texts:[],hasTools:false},{texts:[{index:2,text:"不同版本"}],hasTools:false},
    {texts:[{index:2,text:"在此"}],hasTools:false},{texts:[...payload.texts,...payload.texts],hasTools:false},
  ]) assert.equal(withReplyText(preview,result),undefined);
  assert.equal(withReplyText({...preview,content:[...preview.content,{type:"toolCall"}]},payload),undefined);
  await assert.rejects(readReplyText(undefined,preview),/unavailable/);
});

test("a stale 200 response cannot poison the next read or replace the new cache entry",async t=>{
  let count=0;
  t.mock.method(globalThis,"fetch",async()=>{
    count++;
    if(count===1) return Response.json({texts:[{index:2,text:"另一则回复"}],hasTools:false});
    if(count===2) return Response.json(null);
    return Response.json(payload);
  });
  const read=()=>readReplyText("another-session",preview);
  await assert.rejects(read(),/Reply changed/);
  await assert.rejects(read(),/Invalid message response/);
  assert.equal(await read(),"在此展开完整的文字\n尾声");
  assert.equal(await read(),"在此展开完整的文字\n尾声");
  assert.equal(count,3);
});

test("a failed payload read is retryable and two consumers share a single successful text read",async t=>{
  const requests=[];
  t.mock.method(globalThis,"fetch",async url=>{
    requests.push(url);
    if(requests.length===1)return new Response(null,{status:503});
    return Response.json(payload);
  });
  const read=()=>readReplyText("reply/session",preview);
  await assert.rejects(read(),/503/);
  assert.deepEqual(await Promise.all([read(),read()]),["在此展开完整的文字\n尾声","在此展开完整的文字\n尾声"]);
  await read();
  assert.deepEqual(requests,Array(2).fill("/api/sessions/reply%2Fsession/entries/answer-9/payload?kind=assistantText"));
});
