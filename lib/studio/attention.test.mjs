import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti=createJiti(import.meta.url);
const { organizeWork }=await jiti.import("./attention.ts");
const { recentRuns }=await jiti.import("./runs.ts");
const { batchSchema }=await jiti.import("./batches/schema.ts");

const session=(id,startedAt,extra={})=>({id,startedAt,runtime:"running",lastPromptFailed:false,pendingApproval:false,...extra});
const approval={activityWait:{kind:"approval",since:18}};
const ids=list=>list.map(item=>item.id);

test("Studio surfaces live approvals once, before ordinary activity, with human answers and goals preserved",()=>{
  const snapshots=[
    session("idle",0,{runtime:"idle"}),session("other",10),session("live",17,approval),
    session("chat",15,{taskRun:{phase:"waiting_user",updatedAt:20}}),
    session("plan",30,{awaitingPlanApproval:true}),
    session("goal",5,{runtime:"idle",activeGoal:true}),
    session("live",17,approval),session("native",12,{pendingApproval:true}),
  ];
  const runs=[{id:"owner",state:"running",agentSession:"live",updated:16},
    {id:"user",state:"waiting",updated:23},{id:"queued",state:"queued",updated:31}];
  const result=organizeWork(snapshots,runs);
  assert.deepEqual(ids(result.waiting),["plan","native","chat"]);
  assert.deepEqual(ids(result.linked),["owner"]);
  assert.deepEqual(ids(result.review),["user"]);
  assert.deepEqual(ids(result.running),["queued"]);
  assert.deepEqual(ids(result.chats),["other","goal"]);
  assert.equal(result.additional,4);
});

test("a late approval from an already waiting run is not counted twice, a newer independent prompt is visible",()=>{
  const runs=[{id:"owner",state:"waiting",agentSession:"live",updated:25}];
  const settled=organizeWork([session("live",18,approval)],runs);
  assert.equal(settled.additional,0);
  assert.deepEqual(ids(settled.review),["owner"]);
  const next=organizeWork([session("live",40,approval)],runs);
  assert.equal(next.additional,1);
  assert.deepEqual(ids(next.review),["owner"]);
  assert.deepEqual(ids(next.waiting),["live"]);
  assert.equal(organizeWork([session("live",10,approval)],[{...runs[0],state:"completed"}]).additional,1);
});

test("review and live projections survive a large failed backlog without changing historical sort order",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE runs(id TEXT PRIMARY KEY,updated INTEGER,state TEXT,brief TEXT)");
    batchSchema(db);
    const add=(id,state,updated,extra)=>db.prepare("INSERT INTO runs VALUES(?,?,?,?)")
      .run(id,updated,state,JSON.stringify({id,state,updated,...extra}));
    add("active","running",1); add("later","waiting",5); add("first","waiting",2);
    add("paused","paused",10);add("interrupted","interrupted",25);
    add("queued1","queued",29);add("queued2","queued",30);
    add("orphan","queued",3,{batch:{id:"missing",position:1,total:1}});
    for (let i=0;i<90;i++) add("fail-"+i,"failed",100+i);
    assert.deepEqual(ids(recentRuns(db,4,undefined,0,"review")),["first","later","interrupted","paused"]);
    assert.equal(recentRuns(db,1,undefined,60,"review")[0].id,"fail-56");
    assert.equal(recentRuns(db,1,undefined,0,"attention")[0].id,"fail-89");
    assert.equal(recentRuns(db,1,undefined,0,"all")[0].id,"fail-89");
    assert.equal(recentRuns(db,1,undefined,0,"running")[0].id,"active");
    assert.equal(recentRuns(db,1,undefined,0,"queued")[0].id,"queued1");
    const orphan=recentRuns(db,20,undefined,0,"active").find(r=>r.id==="orphan");
    assert.ok(orphan,"the original queued item remains visible");
    assert.equal(orphan.batchBlocked,true);
  } finally { db.close(); }
});
