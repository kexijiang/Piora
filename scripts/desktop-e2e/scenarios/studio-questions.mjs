import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioPage } from "./studio.mjs";
import { withLateStream } from "../hold-session-stream.mjs";
import { studioProvider } from "../studio-provider.mjs";

let id,provider,settings;
const extension=`export default function(api) {
  api.registerTool({
    name:"piora_fixture_questions",
    label:"核对校对安排",
    description:"Collect four explicit answers in a local UI test. Do not write to any files.",
    parameters:{type:"object",properties:{},additionalProperties:false},
    async execute(_id,_params,signal,_update,ctx) {
      const opts={signal,timeout:300000};
      const [title,time,note,confirm]=await Promise.all([
        ctx.ui.input("待校书名","输入本次校对的书名",opts),
        ctx.ui.requestUserInput("确认交付时间",undefined,[
          {id:"time",kind:"text",question:"什么时候交给编辑？",required:true},
        ],opts),
        ctx.ui.editor("校对说明","核对插图页码",opts),
        ctx.ui.confirm("完成核对","已核对书名、时间和校对说明？",opts),
      ]);
      const good=title==="纸船" && time?.answers?.time?.[0]==="周四上午" &&
        note==="核对插图页码和目录" && confirm===true;
      return {content:[{type:"text",text:good?"FOUR_ANSWERS_IN_ORDER":"INCORRECT_ANSWERS"}]};
    },
  });
}`;

export const studioQuestions={
  id:"studio-questions",
  mode:"loopback-model",
  scope:"One SDK session with a local question tool and four simultaneous prompts",
  coverage:["retain approval before delivery","inspect a pending queue after reload","preserve the answer after failure",
    "read pending questions before the event stream arrives","reconcile the prompt and its draft when Stop fails in transit",
    "discard a late transport error after the server moved to another prompt","verify exact answers and unchanged permissions"],
  limits:["synthetic model and local test extension","injected delivery failures inside the isolated renderer"],
  async prepare(context) {
    context.env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
    const {paths,directory}=context;
    const dir=join(paths.agent,"sessions","--questions-fixture--");
    const cwd=join(directory,"出版计划");
    await mkdir(dir,{recursive:true});
    await mkdir(cwd);
    provider=await studioProvider(context,cwd);
    const tool=join(directory,"questions-fixture.ts");
    await writeFile(tool,extension);
    const config=join(paths.agent,"settings.json");
    const prefs=JSON.parse(await readFile(config,"utf8"));
    await writeFile(config,JSON.stringify({...prefs,extensions:[...(prefs.extensions??[]),tool]}));
    id=randomUUID();
    const timestamp=new Date().toISOString();
    const entries=[
      {type:"session",version:3,id,cwd,timestamp},
      {type:"model_change",id:"30000000",parentId:null,timestamp,provider:"studio-local-fixture",modelId:"default-test"},
      {type:"message",id:"30000001",parentId:"30000000",timestamp,message:{role:"user",content:"准备样稿校对。",timestamp:Date.now()}},
      {type:"message",id:"30000002",parentId:"30000001",timestamp,message:{role:"assistant",content:[{type:"text",text:"好的，请告诉我校对的要求。"}],
        provider:"studio-local-fixture",model:"default-test",api:"openai-completions",stopReason:"stop",timestamp:Date.now(),
        usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}},
      {type:"session_info",id:"30000003",parentId:"30000002",timestamp,name:"核对校对安排"},
    ];
    await writeFile(join(dir,timestamp.replaceAll(":","-")+"_"+id+".jsonl"),entries.map(item=>JSON.stringify(item)).join("\n")+"\n");
    settings=join(paths.agent,"piora","tool-permissions");
    await writeFile(join(settings,id+".json"),JSON.stringify({schemaVersion:2,mode:"ask",revision:1}));
  },
  async run(context) {
    const {page,step,waitUntil}=context;
    const {dialog}=await studioPage(context);
    const surface=page.locator('[data-chat-surface][data-session-id="'+id+'"]');
    const approval=surface.locator("[data-tool-approval]");
    const question=surface.getByTestId("inline-user-input-card");
    const modal=title=>surface.locator('.app-shell-dialog[role="dialog"]').filter({hasText:title});
    const button=(root,name)=>root.getByRole("button",{name,exact:typeof name==="string"});
    const capture=name=>page.screenshot({path:join(context.directory,name+".png"),animations:"disabled"});
    const grant=button(approval,"允许本次");
    const input=modal("待校书名");
    const editor=modal("校对说明");
    const finish=modal("完成核对");
    const errors=[],attempts=[],ack=[];
    let drop;
    // Interrupt selected replies and one Stop for this test session only.
    // All SDK, presence and event-stream traffic goes to the local server.
    let stopAttempts=0;
    let failNextStop=false;
    const route="**/api/agent/"+id;
    const disconnect=()=>{
      assert.equal(drop,undefined);
      const release=Promise.withResolvers();
      drop={release};
      return release.resolve;
    };
    await page.route(route,async request=>{
      const r=request.request();
      const body=r.method()==="POST" ? r.postDataJSON() : null;
      if (["abort","cancel_prompt_submission"].includes(body?.type)) {
        stopAttempts++;
        if (failNextStop) {
          failNextStop=false;
          return request.abort("failed");
        }
      }
      if (body?.type!=="extension_ui_response") return request.continue();
      attempts.push(body);
      if (!drop) return request.continue();
      const planned=drop;
      drop=undefined;
      const timer=setTimeout(planned.release.resolve,16000);
      try { await planned.release.promise; }
      catch (error) { errors.push(error.message); }
      finally { clearTimeout(timer); }
      await request.abort("failed");
    });
    // Intercept only after the real Electron transport has sent this reply.
    // A separate Node fetch doesn't share the desktop's request lifecycle.
    const holdResponse=async()=>{
      const cdp=await page.context().newCDPSession(page);
      const held=Promise.withResolvers();
      const timer=setTimeout(held.resolve,12000);
      const done=Promise.withResolvers();
      let caught=false;
      const paused=new Set();
      const handlePaused=async event=>{
        const {requestId,request,responseStatusCode}=event;
        try {
          if (!caught && request.method==="POST" && request.postData &&
              JSON.parse(request.postData)?.type==="extension_ui_response") {
            caught=true;
            assert.equal(responseStatusCode,200);
            const {body,base64Encoded}=await cdp.send("Fetch.getResponseBody",{requestId});
            const value=JSON.parse(base64Encoded?Buffer.from(body,"base64").toString("utf8"):body);
            ack.push(value.data.status);
            await held.promise;
            await cdp.send("Fetch.failRequest",{requestId,errorReason:"Failed"});
            done.resolve();
          } else await cdp.send("Fetch.continueRequest",{requestId});
        } catch(error) {
          errors.push(error.message);
          await cdp.send("Fetch.failRequest",{requestId,errorReason:"Failed"}).catch(()=>{});
          done.resolve();
        }
      };
      const listener=event=>{
        const pending=handlePaused(event);
        paused.add(pending);
        void pending.finally(()=>paused.delete(pending));
      };
      cdp.on("Fetch.requestPaused",listener);
      await cdp.send("Fetch.enable",{patterns:[{urlPattern:"*/api/agent/"+id,requestStage:"Response"}]});
      return async()=>{
        clearTimeout(timer);
        held.resolve();
        if (caught) await done.promise;
        // Presence and activity updates share this URL. A late continue
        // must reach Chromium before disabling the interception domain.
        cdp.off("Fetch.requestPaused",listener);
        await Promise.all(paused);
        await cdp.send("Fetch.disable");
        await cdp.detach();
      };
    };
    const checkMode=async()=>{
      for(const name of [id,"default"]){
        const saved=JSON.parse(await readFile(join(settings,name+".json"),"utf8"));
        assert.equal(saved.mode,"ask");
      }
      assert.deepEqual(provider.failures,[]);
      assert.deepEqual(errors,[]);
    };
    const open=async()=>{
      const row=page.locator('[data-session-drag-id="'+id+'"]');
      const reveal=page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).first();
      if(!await row.isVisible() && await reveal.isVisible()) await reveal.click();
      await row.click();
    };
    try {
      await step("undelivered-approval-remains-actionable",async()=>{
        await dialog().locator("[data-studio-close]").click();
        await open();
        await surface.locator("textarea").first().fill("请依次核对样稿的交接安排。STUDIO_QUESTIONS");
        await button(surface,/^(发送|Send)$/).click();
        await grant.waitFor();
        const release=disconnect();
        try {
          await grant.click();
          await approval.locator('[data-response-state="sending"]').waitFor();
          assert.ok(await grant.isDisabled());
          await page.keyboard.press("Escape");
          await capture("02-sending");
        } finally { release(); }
        await approval.getByRole("alert").filter({hasText:/没收到确认/}).waitFor();
        assert.equal(attempts.length,1);
        assert.equal(attempts[0].confirmed,true);
        assert.ok(await grant.isEnabled());
        await checkMode();
        await capture("03-unconfirmed");
        await grant.click();
        await input.getByText(/还有 3 条请求/).waitFor();
        assert.deepEqual(attempts[1],attempts[0]);
        await capture("04-queue");
      });
      await step("reload-while-four-requests-are-pending",async()=>{
        const stream=await withLateStream(context,id,async waitForStream=>{
          await context.reload();
          if(!await surface.isVisible()) await open();
          await input.getByText(/还有 3 条请求/).waitFor({timeout:20000});
          assert.equal(await question.count(),0);
          assert.equal(await editor.count(),0);
          assert.equal(await finish.count(),0);
          await waitForStream();
          await input.getByRole("textbox").fill("纸船");
          await capture("05-restored");
        });
        assert.ok((await stream.response())?.ok());
        assert.equal(await input.getByRole("textbox").inputValue(),"纸船");
        await button(input,"提交").click();
        await question.getByText(/还有 2 条请求/).waitFor();
        await checkMode();
      });
      await step("observe-the-active-question-after-stop-is-not-acknowledged",async()=>{
        const reply=question.getByRole("textbox");
        await reply.fill("周三上午");
        failNextStop=true;
        const [refreshed]=await Promise.all([
          page.waitForResponse(r=>r.url().includes("/api/agent/"+id+"/events?") && r.request().method()==="GET"),
          button(surface,/^(停止智能体|Stop agent)$/).click(),
        ]);
        assert.ok(refreshed.ok());
        assert.equal(stopAttempts,1);
        await surface.getByText(/尚未确认停止/).waitFor();
        await question.getByText(/还有 2 条请求/).waitFor();
        assert.equal(await reply.inputValue(),"周三上午");
        assert.equal(attempts.length,3);
        await capture("05b-stop");
      });
      await step("keep-typed-answer-after-network-failure-and-retry-explicitly",async()=>{
        const reply=question.getByRole("textbox");
        await reply.fill("周三上午");
        const release=disconnect();
        try {
          await button(question,/提交回答/).click();
          await question.locator('[data-response-state="sending"]').waitFor();
          assert.equal(await reply.isEditable(),false);
        } finally { release(); }
        await question.getByRole("alert").waitFor();
        assert.equal(await reply.inputValue(),"周三上午");
        assert.equal(attempts.length,4);
        await capture("06-draft");
        await reply.fill("周四上午");
        const loseAck=await holdResponse();
        const interrupted=page.waitForEvent("requestfailed",r=>r.url().endsWith("/api/agent/"+id) &&
          r.method()==="POST" && r.postDataJSON()?.type==="extension_ui_response").catch(()=>null);
        try {
          await button(question,/提交回答/).click();
          await waitUntil(()=>ack.length===1 || errors.length,"acknowledgement from the live bridge");
          assert.deepEqual(errors,[]);
          await editor.getByText(/还有 1 条请求/).waitFor();
          assert.deepEqual(ack,["answered"]);
          assert.equal(await question.count(),0);
          assert.equal(await editor.getByRole("textbox").inputValue(),"核对插图页码");
          await editor.getByRole("textbox").fill("核对插图页码和目录");
        } finally { await loseAck(); }
        assert.ok(await interrupted,"the renderer lost the HTTP reply after SSE advanced");
        assert.equal(attempts[3].id,attempts[4].id);
        assert.deepEqual(attempts[3].answers,{time:["周三上午"]});
        assert.deepEqual(attempts[4].answers,{time:["周四上午"]});
        await capture("07-next");
      });
      await step("verify-no-duplicate-response-or-stale-alert-on-final-question",async()=>{
        assert.equal(await editor.getByRole("alert").count(),0);
        await button(editor,"提交").click();
        await finish.getByText("完成核对",{exact:true}).waitFor();
        assert.equal(await finish.locator("[data-response-state]").count(),0);
        await button(finish,"确认").click();
        await waitUntil(()=>provider.calls.some(c=>c.kind==="received-all"),"SDK observed all four answers");
        await surface.getByText("四项答复都已收到，校对安排已核对。",{exact:true}).waitFor();
        await button(surface,/^(发送|Send)$/).waitFor();
        await surface.getByText("准备样稿校对。",{exact:true}).waitFor();
        await surface.getByText(/尚未确认停止/).waitFor({state:"hidden"});
        assert.equal(await button(surface,/^(停止智能体|Stop agent)$/).count(),0);
        assert.equal(await surface.getByText("四项答复都已收到，校对安排已核对。",{exact:true}).count(),1);
        assert.equal(attempts.length,7);
        assert.equal(stopAttempts,1);
        assert.equal(new Set(attempts.map(r=>r.id)).size,5);
        assert.equal(provider.calls.filter(c=>c.kind==="open-questions").length,1);
        assert.equal(provider.calls.filter(c=>c.kind==="received-all").length,1);
        assert.equal(await surface.locator("[data-response-state]").count(),0);
        await checkMode();
        await capture("08-done");
      });
    } finally {
      drop?.release.resolve();
      await page.unroute(route);
    }
  },
};
