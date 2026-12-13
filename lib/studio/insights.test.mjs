import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import JSZip from "jszip";

const root = mkdtempSync(join(tmpdir(),"studio-insights-"));
test.beforeEach(()=>{ process.env.PI_CODING_AGENT_DIR = join(root,randomUUID()); });
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
const jiti = createJiti(import.meta.url);
const { transact,write } = await jiti.import("./database.ts");
const { upsertApp,editEntry,appVersion,setFlag } = await jiti.import("./catalog.ts");
const { entryFilters,entryPage } = await jiti.import("./entries.ts");
const { chartPoints,figureText,targetProgress } = await jiti.import("./insight-display.ts");
const { parseInsight,periodBounds,scopeParams,validGoal } = await jiti.import("./insight-options.ts");
const { goalProgress,insightReport,saveInsight } = await jiti.import("./insights.ts");
const { decimalValue,amountMean,amountText,addAmount,blankAmount } = await jiti.import("./decimal.ts");
const { publish } = await jiti.import("./publishing/publish.ts");
const { templates } = await jiti.import("./templates.ts");

const spec = { title:"稿费", description:"", icon:"pen",
  fields:[{name:"作品",kind:"text"},{name:"日期",kind:"date"},{name:"金额",kind:"number"},
    {name:"费率",kind:"number",total:false},{name:"备注",kind:"multiline"}],
  steps:[{kind:"record",title:"记录",text:""}] };
const create = (s=spec)=>write(db=>upsertApp(db,{spec:s}));
const add = (app,book,day,amount)=>write(db=>editEntry(db,{appId:app.id,appRevision:app.revision,
  values:{作品:book,日期:day,金额:amount,备注:"DO_NOT_EXPOSE_NOTES"},note:"PRIVATE"}));
const now = new Date(2028,1,20,14).getTime();
const request = (app,other={})=>({appId:app.id,appRevision:app.revision,revision:app.insightRevision ?? 0,
  insight:{period:"month",axis:"日期",measure:"金额",dimension:"作品",...other}});
const report = (app,other={},at=now)=>transact(db=>insightReport(db,request(app,other),at));
const read = (app,scope,query={})=>{
  const params = new URLSearchParams({...scopeParams(scope),...query});
  const {filter,options} = entryFilters(params);
  return transact(db=>entryPage(db,app.id,0,filter,undefined,options));
};
const scope = {axis:"日期",start:"2028-02-01",end:"2028-02-29"};

test("decimal totals preserve signs, small scientific values and large integers without accepting partial numbers",()=>{
  const total = blankAmount();
  for (const v of ["9007199254740993.50",".2","-.01","1e-8","+0.1","0.","-9e2"]) addAmount(total,decimalValue(v));
  assert.equal(amountText(total),"9007199254740093.79000001");
  for (const v of ["10 items","0x20","Infinity","NaN","1e123456","1e-888",".",""," 2","12.4%",null,1]) assert.equal(decimalValue(v),undefined);
  assert.equal(amountText(decimalValue("1000")),"1000");
  assert.equal(amountText(decimalValue("-0.000")),"0");
  assert.equal(amountMean(decimalValue("1"),6),"0.1667");
  assert.equal(amountMean(decimalValue("-0.00005"),1),"-0.0001");
  assert.equal(amountMean(decimalValue("9"),0),"");
  const app=create();
  add(app,"A","2028-02-01","9007199254740993.50");add(app,"A","2028-02-02",".2");
  assert.equal(report(app).amount,"9007199254740993.7");
  assert.deepEqual(read(app,scope).totals,[{name:"金额",sum:"9007199254740993.7",count:2,mean:"4503599627370496.85"}]);
});

test("date bounds, signed amounts, blanks and exact groups agree across summary, clicked bars and office export",async()=>{
  const app=create();
  add(app,"南","2028-02-01","0.1");add(app,"南","2028-02-01","0.2");
  add(app,"南方","2028-02-29","-0.45");add(app,"","2028-02-29","");
  add(app,"不在本月","2028-03-01","20");add(app,"无日期","","5");
  add(create(),"不同应用","2028-02-01","500");
  const result=report(app);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|DO_NOT_EXPOSE|不在本月|无日期|不同应用/);
  assert.deepEqual([result.amount,result.average,result.rows,result.included,result.undated,result.activeDays],["-0.15","-0.05",4,3,1,2]);
  assert.deepEqual(result.groups.map(row=>[row.member,row.amount,row.rows]),[["南","0.3",2],["","0",1],["南方","-0.45",1]]);
  assert.equal(result.series.length,29);
  assert.equal(result.series[0].amount,"0.3");assert.equal(result.series[1].rows,0);
  assert.deepEqual(result.series[28],{start:"2028-02-29",end:"2028-02-29",amount:"-0.45",rows:2,included:1});
  const selected={...scope,dimension:"作品",member:"南"};
  assert.equal(read(app,selected).totals[0].sum,0.3);
  assert.equal(read(app,{...selected,member:""}).count,1);
  assert.equal(read(app,selected,{q:"南方"}).count,0);
  assert.equal(read(app,{...scope,start:"2028-02-29"},{dateField:"日期",month:"2028-02",order:"calendar"}).count,2);
  const options={id:app.id,revision:1,params:new URLSearchParams(scopeParams(selected)).toString(),
    snapshot:result.snapshot,count:2,format:"xlsx",language:"zh-CN"};
  const archive=await JSZip.loadAsync((await publish(options)).file);
  const raw=await archive.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(raw,/>南</);assert.doesNotMatch(raw,/南方|不在本月|无日期/);
  assert.match(await archive.file("xl/worksheets/sheet2.xml").async("string"),/<v>0.3<\/v>/);
  add(app,"南","2028-02-08","1");
  await assert.rejects(publish(options),/Changed elsewhere/);
});

test("old text never turns into a number by prefix after a field changes type",()=>{
  const old=create({...spec,fields:spec.fields.map(f=>f.name==="金额" ? {...f,kind:"text"} : f)});
  add(old,"旧记录","2028-02-04","1000 枚");add(old,"可以计入","2028-02-05","99.20");
  const app=write(db=>upsertApp(db,{id:old.id,revision:old.revision,spec}));
  const screen=read(app,scope);
  assert.deepEqual(screen.totals,[{name:"金额",sum:99.2,count:1}]);
  assert.deepEqual(screen.invalidTotals,["金额"]);
  assert.equal(report(app).included,1);assert.equal(report(app).average,"99.2");
  assert.equal(report(app,{measure:""}).amount,"2");
});

test("aggregation is not limited to one page, top ten and remaining groups conserve the total",()=>{
  const app=create();
  write(db=>{
    for(let i=0;i<301;i++) editEntry(db,{appId:app.id,appRevision:1,
      values:{作品:"书"+(i%11),日期:"2028-02-"+String((i%20)+1).padStart(2,"0"),金额:"100.10"}});
  });
  const result=report(app);
  assert.equal(result.amount,"30130.1");
  assert.equal(result.groups.length,10);
  assert.equal(result.groups.reduce((n,g)=>n+g.rows,result.other.rows),301);
  assert.equal(result.other.rows,27);
  const filtered=report(app,{period:"custom",start:"2028-02-02",end:"2028-02-02"});
  assert.equal(filtered.rows,15);assert.equal(filtered.series.length,1);
  const year=report(app,{period:"year"});
  assert.equal(year.interval,"month");assert.equal(year.series.length,12);assert.equal(year.series[1].amount,"30130.1");
  add(app,"早","0001-01-01","1");add(app,"晚","9999-12-31","1");
  const history=report(app,{period:"all"});
  assert.equal(history.interval,"year");assert.ok(history.series.length<=36);
  assert.equal(history.series.reduce((n,t)=>n+t.rows,0),303);
  assert.equal(history.series.at(-1).end,"9999-12-31");
});

test("preferences use an independent version, keep home opt-in and never enter portable app versions",()=>{
  let app=create();
  add(app,"未公开书名","2028-02-09","20");
  const progress=()=>transact(db=>goalProgress(db,app.id,app.insightRevision,now));
  const initial=request(app,{goal:"30"});
  app=write(db=>saveInsight(db,initial));
  assert.equal(app.insightRevision,1);assert.equal(app.revision,1);
  assert.throws(progress,/insightHidden/);
  assert.throws(()=>write(db=>saveInsight(db,initial)),/Changed elsewhere/);
  app=write(db=>saveInsight(db,request(app,{goal:"30",onHome:true})));
  assert.deepEqual(progress(),{amount:"20",rows:1,included:1});
  assert.ok(!("insight" in appVersion(app)));
  app=write(db=>upsertApp(db,{id:app.id,revision:app.revision,spec}));
  assert.equal(app.insight.onHome,true);assert.equal(app.insightRevision,2);
  app=write(db=>setFlag(db,{id:app.id,revision:app.revision,flag:"archived",value:true}));
  assert.throws(progress,/insightHidden/);
  app=write(db=>setFlag(db,{id:app.id,revision:app.revision,flag:"archived",value:false}));
  app=write(db=>upsertApp(db,{id:app.id,revision:app.revision,spec:{...spec,fields:spec.fields.filter(f=>f.name!=="日期")}}));
  assert.equal(app.insight,undefined);assert.equal(app.insightRevision,3);
  assert.throws(progress,/insightHidden/);
});

test("calculated fields, local entry timestamps, all calendar periods and strict scope validation",()=>{
  const app=create(templates("zh-CN")[0]);
  write(db=>{
    const create=(day,words)=>{
      const row=editEntry(db,{appId:app.id,appRevision:1,values:{作品:"远山",章节:"树",字数:words,千字单价:"35"}});
      db.prepare("UPDATE entries SET data=json_set(data,'$.created',?) WHERE id=?").run(new Date(day).getTime(),row.id);
    };
    create("2028-03-11T23:59:59.999","200");create("2028-03-12T00:00:00","2400");
    create("2028-03-12T23:59:59.999","100");create("2028-03-13T00:00:00","200");
  });
  const range={axis:"",start:"2028-03-12",end:"2028-03-12"};
  const result=report(app,{...range,measure:"预估稿费",period:"custom"});
  assert.equal(result.amount,"87.5");assert.equal(result.rows,2);assert.equal(read(app,range).count,2);
  assert.deepEqual(periodBounds("7","2028-03-04"),{start:"2028-02-27",end:"2028-03-04"});
  assert.deepEqual(periodBounds("30","2028-03-01"),{start:"2028-02-01",end:"2028-03-01"});
  assert.throws(()=>read(app,{...range,axis:"日期"}),/insightFields/);
  assert.throws(()=>read(app,{...range,member:"X"}),/Invalid text/);
  assert.throws(()=>report(app,{...range,measure:"千字单价"}),/insightFields/);
  assert.throws(()=>parseInsight(spec,{axis:"作品",period:"all"}),/insightFields/);
  assert.throws(()=>parseInsight(spec,{dimension:"备注",period:"all"}),/insightFields/);
  assert.throws(()=>parseInsight(spec,{period:"custom",start:"2028-02-02",end:"2028-02-01"}),/insightRange/);
  assert.throws(()=>parseInsight(spec,{period:"all",goal:"-2"},true),/insightGoal/);
  assert.ok(!validGoal("1.5","") && validGoal("1.5","金额") && !validGoal("Infinity","金额"));
});

test("home uses the same exact totals as insights for blanks, repeated decimals, missing fields and row counts",()=>{
  let app=create({...spec,fields:spec.fields.filter(f=>f.name!=="金额")});
  write(db=>editEntry(db,{appId:app.id,appRevision:1,values:{日期:"2028-02-09"}}));
  app=write(db=>upsertApp(db,{id:app.id,revision:app.revision,spec}));
  for (const amount of ["0.25","0.25","-0.92",""]) add(app,"南","2028-02-09",amount);
  add(app,"北","","12");
  add(app,"春","2028-03-02","100");
  add(create(),"其他","2028-02-09","200");
  for (const [options,rows,included,amount] of [
    [{},5,3,"-0.42"],
    [{measure:""},5,5,"5"],
    [{axis:"",period:"all"},7,5,"111.58"],
    [{measure:"",axis:"",period:"all"},7,7,"7"],
    [{period:"custom",start:"2028-01-01",end:"2028-01-02"},0,0,"0"],
  ]) {
    app=write(db=>saveInsight(db,request(app,{...options,goal:"10",onHome:true})));
    const shown=transact(db=>goalProgress(db,app.id,app.insightRevision,now));
    assert.deepEqual(shown,{rows,included,amount});
    const actual=report(app,options);
    assert.deepEqual(shown,{rows:actual.rows,included:actual.included,amount:actual.amount});
  }
});

test("drilled entries can narrow by a different calendar axis and never share matches between queries",()=>{
  const app=create({...spec,fields:[...spec.fields,{name:"校对日",kind:"date"},
    {name:"进度",kind:"choice",choices:["待校","已校"]}]});
  write(db=>{
    for (const [book,day,review,status] of [["渡口","02","13","已校"],["渡口","01","13","待校"],
      ["渡口","02","15","待校"],["渡口续","02","13","待校"]]) {
      editEntry(db,{appId:app.id,appRevision:1,values:{作品:book,日期:"2028-02-"+day,金额:"3.4",校对日:"2028-04-"+review,进度:status}});
    }
  });
  const window={...scope,start:"2028-02-02",dimension:"作品",member:"渡口"};
  const calendar=read(app,window,{dateField:"校对日",month:"2028-04",day:"2028-04-13",order:"calendar"});
  assert.deepEqual(calendar.days.map(d=>[d.day,d.count]),[["2028-04-13",1],["2028-04-15",1]]);
  assert.equal(calendar.count,1);
  assert.deepEqual(calendar.groups,[{label:"已校",count:1}]);
  assert.equal(calendar.totals[0].sum,3.4);
  transact(db=>{
    const page=(member,choice)=>entryPage(db,app.id,0,"",undefined,{scope:{...window,member},choice});
    assert.equal(page("渡口").totals[0].sum,6.8);
    assert.equal(page("渡口续","待校").count,1);
    assert.equal(page("渡口续","已校").count,0);
    assert.equal(page("渡口","待校").rows[0].values.校对日,"2028-04-15");
    assert.deepEqual(db.prepare("PRAGMA temp.table_info(entry_matches)").all().map(col=>col.type),["INTEGER"]);
  });
  assert.equal(transact(db=>db.prepare("SELECT count(*) AS n FROM sqlite_temp_master WHERE name='entry_matches'").get().n),0);
});

test("charts keep signs, show the shared baseline and avoid rounding a pending goal to completion",()=>{
  const out=chartPoints([{amount:"-12.25"},{amount:"12.25"},{amount:"0"}]);
  assert.equal(out.base,50);
  assert.deepEqual(out.points.map(p=>[p.bottom,p.height,p.negative,p.zero]),
    [[0,50,true,false],[50,50,false,false],[50,0,false,true]]);
  assert.deepEqual(chartPoints([{amount:"0"}]).points,[{bottom:0,height:0,negative:false,zero:true}]);
  assert.equal(figureText("9007199254740993.15"),"9,007,199,254,740,993.15");
  assert.deepEqual(targetProgress("-1","2"),{label:"0%",width:0});
  assert.equal(targetProgress("999.999999999999999999","1000").label,"99.9%");
  assert.equal(targetProgress("0.0001","50000").label,"<0.1%");
  assert.equal(targetProgress("1200","1000").label,"120%");
  assert.equal(targetProgress("1"+"0".repeat(350),"1").width,100);
});
