import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listenForBrowser } from "../../lib/http/browser-listener.mjs";

const provider = "studio-local-fixture";
const original = {
  title:"图书校审",description:"给每本书整理初读意见。",icon:"book",
  fields:[{ name:"书名",kind:"text",required:true }],
  steps:[{ kind:"prompt",title:"初审",text:"FIRST_PASS {{书名}}" }],
};

function send(res, model, content, call) {
  res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
  function emit(choices,usage) {
    res.write("data: " + JSON.stringify({
      id:"studio-fixture",object:"chat.completion.chunk",created:Math.floor(Date.now()/1000),model,choices,usage,
    }) + "\n\n");
  }
  const delta = call ? {tool_calls:[{
    index:0,id:"studio-terminal-01",type:"function",
    function:call==="questions" ? {name:"piora_fixture_questions",arguments:"{}"} : { name:"powershell",arguments:JSON.stringify({command:typeof call==="string" ? call : "node --test proof.test.mjs"}) },
  }]} : {content};
  emit([{index:0,delta:{role:"assistant",...delta},finish_reason:null}]);
  emit([{index:0,delta:{},finish_reason:call ? "tool_calls":"stop"}]);
  emit([],{prompt_tokens:120,completion_tokens:30,total_tokens:150});
  res.end("data: [DONE]\n\n");
}

/** Model responses alone are synthetic. Only test data and this loopback provider enter the isolated profile. */
export async function studioProvider({ paths, registerCleanup, report },project) {
  const calls = [], failures = [], holds = [];
  const fixture = { calls, failures, holds };
  const server = createServer(async (req,res) => {
    const chunks = [];
    try {
      for await (const item of req) chunks.push(item);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const tools = (body.tools ?? []).map(t => t.function?.name);
      const messages = JSON.stringify(body.messages);
      const last = body.messages.at(-1);
      const prompt = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
      assert.doesNotMatch(messages,/PRIVATE_METADATA_MUST_NOT_LEAK|DO_NOT_SHARE_SCOPE/);
      const row = {model:body.model,at:Date.now(),kind:"utility",tools:tools.length};
      calls.push(row);
      assert.ok(calls.length < 35,"unexpected repeated requests");
      let content = "校审任务", tool = false;
      if (/precise session title editor/.test(prompt)) {
        row.kind = "title";
      } else if (prompt.startsWith("根据校样登记写一句小结 ")) {
        row.kind="recent";
        const text=prompt.slice("根据校样登记写一句小结 ".length);
        assert.equal(tools.length,0);
        assert.doesNotMatch(messages,/旧版编号016|个人待核对事项|蒋编辑|前日旧稿|校对人|旧版登记号|@note/);
        if (text!=="[]") assert.deepEqual(JSON.parse(text),[{篇名:"北岸新章"}]);
        row.recent=text;
        content=text==="[]"?"没有可供摘录的记录。":"本次校样为《北岸新章》。";
      } else if (messages.includes("Extract records, one per item")) {
        row.kind = "extract-rows";
        assert.equal(tools.length,0);
        assert.equal(body.model,"economy-test");
        assert.doesNotMatch(messages,/PRIVATE_NOTE|PRIVATE_QUESTION|PRIVATE_REMAINDER|交第三章校样|登记事项/);
        const data = JSON.parse(prompt);
        assert.deepEqual(Object.keys(data).sort(),["columns","text"]);
        assert.deepEqual(data.columns,[
          {name:"事项",kind:"text"},{name:"截止日期",kind:"date"},
          {name:"进度",kind:"choice",choices:["待办","进行中","已完成"]},
          {name:"备注",kind:"multiline"},
        ]);
        if (data.text.includes("待确认的校样时间")) {
          assert.equal(data.text,"待确认的校样时间");
          assert.doesNotMatch(messages,/无关章节|评审记录|后续留在本地/);
          const hold = {closed:false};
          holds.push(hold);
          res.once("close",()=>{hold.closed=true;});
          return;
        }
        assert.match(data.text,/2027-03-06 核对引文，待办/);
        assert.match(data.text,/排版样章/);
        content = JSON.stringify({rows:[
          {quote:"排版样章到三月九日，进行中",values:{事项:"排版样章",截止日期:"2027-02-30",进度:"进行中"}},
          {quote:"虚构的新任务",values:{事项:"不应出现",截止日期:"2027-01-01",进度:"已完成"}},
          {quote:"2027-03-06 核对引文，待办",values:{事项:"核对引文",截止日期:"2027-03-06",进度:"待办"}},
          {quote:"讨论封面颜色，尚未定日期",values:{事项:"讨论封面颜色",截止日期:"2027-04-20",进度:"已完成"}},
        ]});
      } else if (messages.includes("Design ONE reusable Piora app.")) {
        assert.equal(tools.length,0);
        const {request,prior} = JSON.parse(prompt);
        if (request.includes("无效草稿")) {
          row.kind = "invalid";
          content = '{"title":"do not save","steps":[{"kind":"untrusted","text":"oops"}]}';
        } else if (prior) {
          row.kind = "refine";
          assert.equal(prior.steps[0].text,original.steps[0].text);
          assert.match(request,/复审/);
          content = JSON.stringify({...prior,description:"初审后交给第二步复审。",steps:[...prior.steps,
            {kind:"prompt",role:"复审员",title:"复审",text:"SECOND_PASS {{@1}}"},
            {kind:"report",title:"合并结论",text:"《{{书名}}》 · {{@last}}"},
          ]});
        } else if (request.includes("海港文集")) {
          const input = JSON.parse(request);
          assert.equal(input.example,"先看时间线，再检查封底的蓝色船票。");
          row.kind = "extract";
          content = JSON.stringify({...original,steps:[
            {kind:"text",title:"整理出版要求",text:"为《{{书名}}》检查时间线和封底。"},
            {kind:"report",title:"生成核对单",text:"{{@1}}"},
          ]});
        } else {
          row.kind = "design";
          assert.match(request,/校审/);
          content = "\x60\x60\x60json\n"+JSON.stringify(original)+"\n\x60\x60\x60";
        }
      } else if (messages.includes("Return up to four short phrases")) {
        assert.doesNotMatch(messages,/蓝色船票/);
        row.kind = "expand";
        content = "封底\n海港文集";
      } else if (messages.includes("Answer the question exclusively") && prompt.includes("校样送达北岸")) {
        row.kind="excerpts";
        assert.equal(body.model,"economy-test");
        assert.equal(tools.length,0);
        assert.doesNotMatch(messages,/其他安排|PRIVATE_NEIGHBOR|未选内容|私人便笺|原件库|海港资料|desktop-e2e-/);
        const data=JSON.parse(prompt);
        assert.equal(body.messages.length,2);
        assert.deepEqual(data,{
          question:"校样送达北岸的时间和地点？",
          excerpts:[
            {id:1,title:"交接单",text:"地点在北岸图书馆。"},
            {id:2,title:"寄送批次.txt",text:"A-17/B 在周三上午九点送达。"},
          ],
        });
        content="周三上午九点 [2]，北岸图书馆 [1]。附注待核对 [03] [0] [9]。";
      } else if (messages.includes("Answer the question exclusively")) {
        row.kind = "answer";
        const { excerpts } = JSON.parse(prompt);
        assert.equal(excerpts.length,1);
        assert.equal(excerpts[0].title,"装帧说明");
        assert.match(excerpts[0].text,/蓝色船票/);
        content = "封底用蓝色船票 [1]。";
      } else if (prompt.includes("校样寄出")) {
        row.kind = "citations";
        assert.equal(tools.length,0);
        const schedule = prompt.match(/\[(\d+)\] 稿件流程\.docx/);
        const address = prompt.match(/\[(\d+)\] 交接勘误/);
        assert.ok(schedule && address);
        assert.match(prompt,/周三下午三点/);
        assert.match(prompt,/东侧收发室/);
        assert.doesNotMatch(prompt,/Piora workspace|内部明细/);
        content = "周三下午三点寄出 ["+schedule[1]+"]，送往东侧收发室 ["+address[1]+"]。附注 [99]。"+
          "\n\n| 项目 | 结果 |\n|---|---|\n| 寄出时间 | 周三 15:00 |\n| 收件地点 | 东侧收发室 |\n\n- **核对** 收件凭证";
      } else if (prompt.includes("FIRST_PASS")) {
        row.kind = "first";
        assert.equal(tools.length,0);
        if (prompt.includes("暂停中的测试")) {
          const hold = { closed:false };
          holds.push(hold);
          res.once("close",() => { hold.closed = true; });
          return;
        }
        if (prompt === "FIRST_PASS 南风集") {
          row.kind = "repeat";
          if (calls.filter(r=>r.kind==="repeat").length === 1) {
            res.writeHead(400,{"Content-Type":"application/json"});
            res.end(JSON.stringify({error:{message:"未能完成校审，请核对后重试。"}}));
            return;
          }
        } else assert.equal(prompt,"FIRST_PASS 春水谣");
        content = "初审保留标题";
      } else if (prompt.includes("SECOND_PASS")) {
        row.kind = "second";
        assert.match(messages,/本步骤分工 · 复审员/);
        assert.equal(tools.length,0);
        assert.equal(prompt,"SECOND_PASS 初审保留标题");
        content = "复审建议核对插图";
      } else if (tools.includes("piora_fixture_questions") && messages.includes("STUDIO_QUESTIONS")) {
        if (last.role === "tool") {
          row.kind="received-all";
          assert.match(prompt,/FOUR_ANSWERS_IN_ORDER/);
          content="四项答复都已收到，校对安排已核对。";
        } else {
          row.kind="open-questions";
          assert.equal(calls.filter(c=>c.kind==="open-questions").length,1);
          tool="questions";
        }
      } else if (tools.includes("powershell") && messages.includes("STUDIO_DECLINE")) {
        if (last.role === "tool") {
          row.kind="declined";
          assert.match(prompt,/declined|blocked|cancelled|denied|rejected/i);
          assert.doesNotMatch(prompt,/STUDIO_REAL_TEST_OK|MARKER_WRITTEN/);
          content="已取消操作，未执行测试。";
        } else {
          row.kind="pending-review";
          assert.equal(calls.filter(c=>c.kind==="pending-review").length,1);
          tool="node --test proof.test.mjs\nnode consent-marker.mjs";
        }
      } else if (tools.includes("powershell") && messages.includes("按项目指南复测")) {
        assert.match(messages,/用户要求用以下检查命令结束这个步骤/);
        assert.match(messages,/node --test proof\.test\.mjs/);
        if (last.role==="tool") {
          const failed=calls.filter(c=>c.kind==="verify-tool").length===1;
          row.kind=failed ? "verify-failed" : "verify-ok";
          assert.match(prompt,/STUDIO_REAL_TEST_OK/);
          if (failed) assert.match(prompt,/Command exited with code 1/);
          else assert.doesNotMatch(prompt,/Command exited with code|not ok/);
          content=failed ? "检查返回异常，请核对指南版本。" : "指南版本一致，已完成复测。";
        } else if (!calls.some(c=>c.kind==="verify-claim")) {
          row.kind="verify-claim";
          content="已通过全部测试。";
        } else {
          row.kind="verify-tool";
          tool=true;
        }
      } else if (tools.includes("powershell") && messages.includes("STUDIO_PROOF")) {
        if (last.role === "tool") {
          row.kind = "terminal-result";
          assert.match(prompt,/STUDIO_REAL_TEST_OK/);
          content = "已检查样例项目，文件内容符合要求。";
        } else {
          row.kind = "terminal";
          assert.equal(calls.filter(c => c.kind === "terminal").length,1);
          tool = true;
        }
      }
      send(res,body.model,content,tool);
    } catch (error) {
      failures.push(error.message.slice(0,500));
      if (!res.headersSent) res.writeHead(400);
      res.end(JSON.stringify({ error:{message:"Studio fixture rejected the request"} }));
    }
  });
  await listenForBrowser(server,"127.0.0.1");
  registerCleanup(() => new Promise(resolve => { server.close(resolve);server.closeAllConnections(); }));
  const model = (id,contextWindow,price) => ({
    id, name:id,reasoning:false,input:["text"],contextWindow,maxTokens:8192,
    cost:{input:price,output:price*3,cacheRead:0,cacheWrite:0},
  });
  await writeFile(join(paths.agent,"models.json"),JSON.stringify({providers:{[provider]:{
    api:"openai-completions",apiKey:"fixture-only",baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",
    models:[model("default-test",128000,4),model("economy-test",64000,1),model("long-test",256000,6)],
  }}}));
  const settingsPath = join(paths.agent,"settings.json");
  const settings = JSON.parse(await readFile(settingsPath,"utf8"));
  await writeFile(settingsPath,JSON.stringify({...settings,enabledModels:[provider+"/*"]}));
  // Ask for actual approval inside the isolated profile. Never change the host's tool settings.
  const dir = join(paths.agent,"piora","tool-permissions");
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"default.json"),JSON.stringify({schemaVersion:2,mode:"ask"}));
  await writeFile(join(project,"proof.test.mjs"),[
    "import {test} from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {readFileSync} from 'node:fs';",
    "test('STUDIO_REAL_TEST_OK',() => assert.equal(readFileSync('guide.md','utf8'),'初版 · 需要改动'));",
  ].join("\n"));
  report.provider = { ...fixture, credentials:"synthetic, loopback only" };
  return fixture;
}
