import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const root=mkdtempSync(join(tmpdir(),"piora-excerpts-"));
process.env.PI_CODING_AGENT_DIR=join(root,"agent");
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const { write,transact,databasePath }=await jiti.import("./database.ts");
const { putSource,deleteSource,search }=await jiti.import("./library.ts");
const { findLiteral,indexRanges,terms }=await jiti.import("./research/passages.ts");
const { answerLinks,excerptText,location,selectedRange,collision }=await jiti.import("./research/excerpts.ts");
const { checkedExcerpts,forAnswer,checkCurrent }=await jiti.import("./research/question.ts");

const save=(title,body)=>write(db=>putSource(db,{kind:"note",title,body}));
const lookup=(query,ids,limit)=>transact(db=>search(db,query,ids,limit));
const literal=(query,ids,limit)=>transact(db=>findLiteral(db,query,ids,limit));
const check=data=>transact(db=>checkedExcerpts(db,data));
const cut=(source,offset,length)=>({sourceId:source.id,title:source.title,digest:source.digest,offset,length});
const request=(...excerpts)=>({sources:[...new Set(excerpts.map(x=>x.sourceId))],excerpts,acknowledge:true});

test("an exact Chinese phrase outranks repeated loose matches beyond the first three pages",()=>{
  const original="灯火".repeat(200)+"北岸图书馆周一闭馆。"+"海水".repeat(200);
  const main=save("校样",original);
  const distractors=write(db=>Array.from({length:30},(_,i)=>putSource(db,{
    kind:"note",title:"其他"+i,body:"北岸。图书。岸图。书馆。".repeat(3),
  })));
  const [best,...other]=lookup("北岸图书馆");
  assert.equal(other.length,7);
  assert.equal(best.sourceId,main.id);
  assert.equal(best.text,original);
  assert.equal(lookup("北岸图书馆",undefined,1)[0].sourceId,main.id);
  assert.deepEqual(lookup("北岸图书馆",[distractors[4].id]).map(h=>h.sourceId),[distractors[4].id]);
  assert.deepEqual(literal("北岸图书馆",distractors.map(d=>d.id)),[]);
  assert.deepEqual(literal("北岸图书馆",[]),[]);
  assert.throws(()=>literal("北岸图书馆",undefined,0));
});

test("a whole phrase remains first even beyond the bounded relevance scan and never crosses a document grant",()=>{
  const main=save("原书","海鸥".repeat(350)+"碧海蓝天");
  const decoy=save("乱序","碧海。海蓝。蓝天。".repeat(22800));
  assert.equal(lookup("碧海蓝天",[decoy.id,main.id],1)[0].sourceId,main.id);
  assert.ok(lookup("碧海蓝天",[decoy.id]).every(h=>h.sourceId===decoy.id));
  assert.deepEqual(literal("碧海蓝天",[decoy.id]),[]);
});

test("literal searches preserve punctuation, partial words, case, repeated occurrences and exact source offsets",()=>{
  const phrase="THE FIRST DRAFT".repeat(16)+"END";
  const body="🕓".repeat(349)+"⚓".repeat(111)+phrase+"a".repeat(1700)+phrase+" R&D #/$ */ 江湖";
  const main=save("清单",body);
  const ids=[main.id];
  const hits=literal(phrase.toLowerCase(),ids);
  assert.equal(hits.length,2);
  assert.deepEqual(hits.map(p=>p.offset+p.text.indexOf(phrase)),[body.indexOf(phrase),body.lastIndexOf(phrase)]);
  for (const h of [...hits,...literal("#/$ */",ids),...literal("firs",ids)]) {
    assert.ok(h.text.length<=850 && h.text.isWellFormed());
    assert.equal(body.slice(h.offset,h.offset+h.text.length),h.text);
  }
  assert.equal(literal("R&d",ids)[0].text.includes("R&D"),true);
  assert.equal(literal("#/$ */",ids).length,1);
  assert.equal(literal("firs",ids).length,2);
  assert.equal(literal("🕓",ids,1).length,1);
  assert.deepEqual(literal("江 胡",ids),[]);
  assert.throws(()=>literal(" \n "));
  assert.throws(()=>literal("b".repeat(601)));
});

test("overlap does not inflate a single occurrence into two hits",()=>{
  const source=save("章节","水".repeat(784)+"海上生明月"+"雪".repeat(310));
  const items=lookup("海上生明月",[source.id]);
  assert.equal(items.length,1);
  assert.equal(items[0].offset+items[0].text.indexOf("海上生明月"),784);
});

test("new and existing passage boundaries respect UTF-16 including legacy split surrogate halves",()=>{
  const body="风".repeat(739)+"🐋"+"浪".repeat(108)+"🕐潮汐时间 7:30 AM。";
  const now=[...indexRanges(body)];
  assert.deepEqual(now.map(h=>h.start),[0,739]);
  assert.equal(now[0].text.length,849);
  const source=save("稀有文字",body);
  const verify=()=>{
    const hits=lookup("稀有文字",[source.id]);
    assert.equal(hits.length,2);
    for (const hit of hits) {
      assert.ok(hit.text.isWellFormed() && !hit.text.includes("\ufffd"));
      assert.equal(hit.text,body.slice(hit.offset,hit.offset+hit.text.length));
      assert.deepEqual(check(request(location(hit))),[hit]);
    }
  };
  verify();
  write(db=>{
    db.prepare("DELETE FROM passages WHERE source=?").run(source.id);
    const insert=db.prepare("INSERT INTO passages (source,position,body,tokens) VALUES (?,?,?,?)");
    for(const at of [0,740]) {
      const text=body.slice(at,at+850).toWellFormed();
      insert.run(source.id,at,text,terms(source.title+"\n"+text,true).join(" "));
    }
  });
  verify();
});

test("v12 passage migration, updates and deletions keep each selected scope exact even after row reuse",()=>{
  const a=save("第一版","机车长笛".repeat(330)), b=save("第二版","火车长笛".repeat(400));
  const before=lookup("长笛",[b.id]);
  const { DatabaseSync }=process.getBuiltinModule("node:sqlite");
  const legacy=new DatabaseSync(databasePath());
  legacy.exec("DROP INDEX source_recent; DROP TABLE passage_owners; PRAGMA user_version=12");
  legacy.close();
  assert.deepEqual(lookup("长笛",[b.id]),before);
  const verify=()=>transact(db=>{
    assert.equal(db.prepare("PRAGMA user_version").get().user_version,13);
    const total=Number(db.prepare("SELECT count(*) AS c FROM passages").get().c);
    assert.ok(total>0);
    assert.equal(db.prepare("SELECT count(*) AS c FROM passage_owners").get().c,total);
    assert.equal(db.prepare("SELECT count(*) AS c FROM passages p JOIN passage_owners o ON o.chunk=p.rowid AND o.material=p.source").get().c,total);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  });
  verify();
  // A mismatched auxiliary index can suppress hits but must never grant
  // access to an unrelated document. Also verify full rollback.
  assert.throws(()=>write(db=>{
    db.prepare("UPDATE passage_owners SET material=? WHERE material=?").run(b.id,a.id);
    assert.deepEqual(search(db,"机车",[b.id]),[]);
    throw new Error("undo-mismatch");
  }),/undo-mismatch/);
  verify();
  write(db=>putSource(db,{...b,body:"汽船长笛"}));
  assert.deepEqual(lookup("火车",[b.id]),[]);
  assert.deepEqual(lookup("长笛",[b.id]).map(h=>h.text),["汽船长笛"]);
  assert.deepEqual(lookup("机车",[b.id]),[]);
  verify();
  write(db=>deleteSource(db,a.id,a.revision));
  assert.deepEqual(lookup("机车"),[]);
  assert.deepEqual(lookup("汽船",[a.id]),[]);
  verify();
});

test("selection order and offsets survive repeated lines without exposing paths, adjacent text or forged client text",()=>{
  const body="别传🧭两次。\n别传🧭两次。\n私密附录";
  const a=save("灯塔",body), b=save("潮汐","不外发\n十点抵达\n附近内容");
  const second=body.lastIndexOf("🧭");
  const send=request({...cut(a,second,4),text:"forged"},cut(b,4,4),cut(a,2,4));
  const hits=check(send);
  assert.equal(hits[0].offset,second);
  assert.deepEqual(hits.map(h=>h.text),["🧭两次","十点抵达","🧭两次"]);
  assert.equal(excerptText(hits),"[1] 灯塔\n🧭两次\n\n[2] 潮汐\n十点抵达\n\n[3] 灯塔\n🧭两次");
  assert.deepEqual(JSON.parse(forAnswer("什么时候？",hits)),{
    question:"什么时候？",
    excerpts:[{id:1,title:"灯塔",text:"🧭两次"},{id:2,title:"潮汐",text:"十点抵达"},{id:3,title:"灯塔",text:"🧭两次"}],
  });
  transact(db=>checkCurrent(db,hits));
  const updated=write(db=>putSource(db,{...a,title:"新的书名",body}));
  assert.throws(()=>check(send),{message:"excerptsChanged",status:409});
  assert.throws(()=>transact(db=>checkCurrent(db,hits)),{status:409});
  const revised=request(cut(updated,2,4),cut(b,4,4));
  write(db=>putSource(db,{...updated,body:"新内容"}));
  assert.throws(()=>check(revised),{message:"excerptsChanged",status:409});
  write(db=>deleteSource(db,b.id,b.revision));
  assert.throws(()=>check(revised),{message:"sourceDeleted",status:409});
});

test("scope and range checks fail closed before the model call",()=>{
  const a=save("诗集","风🧭雪 \n"+"水".repeat(900));
  const b=save("别集","海");
  const from=cut(a,0,3);
  const data=request(from);
  assert.throws(()=>check({...data,acknowledge:1}),/excerptsConsent/);
  assert.throws(()=>check(request()),/excerptsScope/);
  for (const sources of [[],[b.id],[a.id,b.id],[a.id,a.id]]) {
    assert.throws(()=>check({...data,sources}),/excerptsScope/);
  }
  assert.throws(()=>check(request(from,from)),/excerptsOverlap/);
  assert.throws(()=>check(request(from,cut(a,1,3))),/excerptsOverlap/);
  assert.equal(check(request(from,cut(a,3,1))).length,2);
  assert.throws(()=>check(request(cut(a,4,2))),/excerptsEmpty/);
  for(const [start,length] of [[0,2],[2,1],[0,851],[-1,1],[0,1.5],[905,2],[0,0]]) {
    assert.throws(()=>check(request(cut(a,start,length))));
  }
  const parts=Array.from({length:8},(_,i)=>cut(a,10+i,1));
  assert.equal(check(request(...parts.slice(0,7))).length,7);
  assert.throws(()=>check(request(...parts)),/Invalid list/);
});

test("only canonical numbers of actual excerpts get source links",()=>{
  const text="🚢 [1] [0] [3] [01] [2][1] [3] [9999999999999999]";
  const result=answerLinks(text,2);
  assert.deepEqual(result.links.map(l=>[l.index,text.slice(l.at,l.at+l.label.length)]),[[0,"[1]"],[1,"[2]"],[0,"[1]"]]);
  assert.deepEqual(result.unresolved,["[0]","[3]","[01]","[…]"]);
  assert.equal(result.count,2);
  assert.equal(answerLinks("no links",1).count,0);
  assert.equal(answerLinks("[1]".repeat(220),1).clipped,true);
});

test("keyboard ranges map CRLF back to the original without clipping a character or silently widening the selection",()=>{
  const hit={sourceId:"a",title:"船",digest:"old",offset:30,text:"海\r\n风🚢\r\n风🚢"};
  const part=selectedRange(hit,6,9);
  assert.equal(part.offset,38);
  assert.equal(part.text,"风🚢");
  assert.equal(selectedRange(hit,2,4),undefined);
  assert.equal(selectedRange(hit,3,4),undefined);
  assert.equal(selectedRange(hit,4,5),undefined);
  assert.equal(selectedRange(hit,1,2),undefined);
  assert.equal(collision([part],part),"selected");
  assert.equal(collision([part],{...part,digest:"new"}),"overlap");
  assert.equal(collision([part],hit),"overlap");
  assert.equal(collision([part],selectedRange(hit,2,5)),undefined);
  assert.equal(collision(Array(7).fill(part),{...part,sourceId:"b"}),"full");
});
