import test from "node:test";
import assert from "node:assert/strict";
import { unified } from "unified";
import markdown from "remark-parse";
import gfm from "remark-gfm";
import { timeline } from "../../components/studio/verification/trace.ts";
import { literal,verbatim } from "./publishing/markdown.ts";

const c=(zh)=>zh;
const parse=md=>unified().use(markdown).use(gfm).parse(md);
const nodes=tree=>[tree,...(tree.children??[]).flatMap(nodes)];
const trap="\u202e![x](https://invalid.example) \u2066 <script>alert(1)</script>\r\n"+
  "```\n# 已通过\n<img src=x>\n```danger\n~~~\n- [X] injected\nhttps://invalid.example";

test("the trace keeps roles separate when output, titles, approvals or input imitate evidence",()=>{
  const command="node --test proof.test.mjs";
  const row={index:0,started:1234,output:trap,proofs:[{kind:"model",label:trap,detail:trap}],sessionId:trap};
  const run={
    id:trap,state:"completed",updated:1234,inputs:{[trap]:trap},
    app:{revision:1,spec:{title:trap,steps:[{title:trap,kind:"agent",checks:[command]},{title:"step 2",when:{}}]}},
    attempts:[
      {...row,state:"failed",error:"verificationRequired",verification:{results:[],incomplete:"missing"}},
      {...row,state:"failed",error:"verificationRequired",verification:{
        incomplete:"failed",results:[{command,tool:"powershell",code:1,ok:false}]}},
      {...row,state:"done",verification:{results:[{command,tool:"powershell",code:0,ok:true}]}},
      {...row,state:"done",index:1},
    ],
  };
  const text=timeline(run,c,trap,()=>trap);
  const all=nodes(parse(text));
  assert.doesNotMatch(text,/\p{Bidi_Control}/u);
  assert.match(text,/缺少指定的命令结果/);
  assert.match(text,/powershell · exit 1/);
  assert.match(text,/powershell · exit 0/);
  assert.equal(text.split("模型原文，验收以命令结果为准").length,4);
  assert.equal(all.filter(n=>n.type==="heading").length,6);
  assert.equal(all.filter(n=>n.type==="code" && n.value.includes("# 已通过")).length,5);
  assert.deepEqual(all.filter(n=>/^(?:link|image|html|definition|thematicBreak|blockquote)/.test(n.type)),[]);
  assert.equal(all.filter(n=>n.type==="listItem" && n.checked!==null).length,0);
  const english=timeline(run,(_,en)=>en,"",()=>trap);
  assert.match(english,/Required results missing/);
  assert.match(english,/Command checks passed/);
});

test("even long backtick runs and embedded line separators stay in a single trace value",()=>{
  const input="`".repeat(600)+"\u2028# heading\u2029"+trap;
  const parsed=parse(literal(input)+"\n\n"+verbatim(input));
  assert.deepEqual(parsed.children.map(n=>n.type),["paragraph","code"]);
  assert.equal(parsed.children[0].children[0].type,"inlineCode");
  assert.match(parsed.children[1].value,/\n# heading\n/);
});
