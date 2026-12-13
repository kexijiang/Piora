import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFixture, fixtureUrl } from "../../scripts/fixtures/react-page.mjs";

const source=String.raw`
import {createRoot} from "react-dom/client";
import {useEffect,useRef,useState} from "react";
import {ExtensionDialog} from "@/components/ExtensionUi";
import {UserInputCard} from "@/components/UserInputCard";
import {I18nProvider,useI18n} from "@/hooks/useI18n";
import {useExtensionDialog} from "@/hooks/useExtensionDialog";
import {getUserInputDraft} from "@/components/workflow/user-input-draft-store";

function Chat(){
  const session=useRef("case");
  const {dialog,queue,receiveDialog,reconcileDialogs}=useExtensionDialog(session,session.current);
  const [shown,show]=useState(true);
  const {setLocale}=useI18n();
  const messages=useRef([]);
  useEffect(()=>{
    window.api={show,receiveDialog,reconcileDialogs,messages:messages.current,
      settle:(index,status)=>status?messages.current[index].resolve({status}):messages.current[index].reject(Error("disconnect")),
      draft:id=>getUserInputDraft(session.current,id),
    };
  },[receiveDialog,reconcileDialogs]);
  function answer(request,value){
    return queue.reply(session.current,request,()=>new Promise((resolve,reject)=>{
      messages.current.push({id:request.id,value,resolve,reject});
    }));
  }
  return <main>
    <button onClick={()=>setLocale("en")}>English</button>
    <div data-chat-surface="primary" style={{position:"relative",height:"calc(100vh - 40px)"}}>
      <textarea aria-label="Draft"/>
      {shown && dialog && (dialog.method==="request_user_input" ?
        <UserInputCard key={dialog.id} sessionId={session.current} request={dialog} onRespond={answer}/> :
        <ExtensionDialog request={dialog} onRespond={answer}/>)}
    </div>
  </main>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><Chat/></I18nProvider>);
`;

async function chat(t) {
  const {page,pageErrors}=await createBrowserFixture(t,source,[
    "components/tool-approval/review.module.css","components/workflow/Workflow.module.css",
  ]);
  await page.goto(fixtureUrl);
  await page.waitForFunction(()=>window.api);
  const emit=(...events)=>page.evaluate(list=>list.forEach(item=>window.api.receiveDialog(item)),events);
  const settle=(i,status)=>page.evaluate(([index,result])=>window.api.settle(index,result),[i,status]);
  const history=()=>page.evaluate(()=>window.api.messages.map(({id,value})=>[id,value]));
  return {page,pageErrors,emit,settle,history};
}
const confirm=id=>({type:"extension_ui_request",id,method:"confirm",toolApproval:true,title:"工具 "+id,message:"sample"});
const close=id=>({type:"extension_ui_request",id,method:"close",reason:"answered"});

test("approval decisions stay pending until confirmed; a crossed failure cannot affect the next grant", {timeout:90000},async t=>{
  const {page,pageErrors,emit,settle,history}=await chat(t);
  await page.setViewportSize({width:360,height:650});
  const layer=page.locator("[data-tool-approval]");
  const button=name=>layer.getByRole("button",{name,exact:true});
  await emit(confirm("A"),confirm("B"),confirm("C"),confirm("B"));
  await layer.getByText(/还有 2 条/).waitFor();
  await button("完全访问…").click();
  await layer.getByText(/其他工具都将获准/).waitFor();
  await button("开启完全访问并设为默认").click();
  await layer.locator('[data-response-state="sending"]').waitFor();
  assert.ok(await button("允许本次").isDisabled());
  await page.keyboard.press("Escape");
  assert.deepEqual(await history(),[["A",{value:"full"}]]);
  await emit(close("C"),confirm("A"));
  await settle(0,null);
  await layer.getByRole("alert").filter({hasText:/没收到确认/}).waitFor();
  assert.match(await layer.innerText(),/还有 1 条/);
  assert.equal(await button("返回核对").count(),0,"another full grant needs its own review");
  assert.ok(await layer.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  await button("拒绝").click();
  await emit(close("A"));
  await layer.getByRole("heading",{name:/工具 B/}).waitFor();
  assert.equal(await layer.getByRole("alert").count(),0);
  await button("允许本次").click();
  await settle(1,null);
  assert.equal(await layer.getByRole("alert").count(),0);
  assert.ok(await button("拒绝").isDisabled());
  await settle(2,"answered");
  await layer.waitFor({state:"detached"});
  assert.deepEqual(await history(),[["A",{value:"full"}],["A",{cancelled:true}],["B",{confirmed:true}]]);
  assert.deepEqual(pageErrors,[]);
});

test("a failed text answer survives a hidden card and replay, then only a confirmed close clears its draft", {timeout:90000},async t=>{
  const {page,pageErrors,emit,settle,history}=await chat(t);
  const question={type:"extension_ui_request",method:"request_user_input",id:"a",title:"关于灯塔",
    questions:[{id:"date",kind:"text",question:"交稿日期",required:true}]};
  const input={type:"extension_ui_request",method:"input",id:"b",title:"出版地"};
  const card=page.getByTestId("inline-user-input-card");
  const answer=card.getByRole("textbox");
  await emit(question,input);
  await answer.fill("周三交稿");
  await card.getByRole("button",{name:/提交回答/}).click();
  await card.locator('[data-response-state="sending"]').waitFor();
  assert.equal(await answer.isEditable(),false);
  await answer.press("Control+Enter");
  await answer.press("Escape");
  await settle(0,null);
  await card.getByRole("alert").waitFor();
  assert.equal(await answer.inputValue(),"周三交稿");
  assert.equal((await history()).length,1);
  await page.evaluate(()=>window.api.show(false));
  await card.waitFor({state:"detached"});
  await page.evaluate(()=>window.api.reconcileDialogs(["a","b"]));
  await emit(question,input);
  await page.evaluate(()=>window.api.show(true));
  await card.getByRole("alert").waitFor();
  assert.equal(await answer.inputValue(),"周三交稿");
  assert.deepEqual(await page.evaluate(()=>window.api.draft("a").answers),{date:["周三交稿"]});
  await answer.fill("周四上午");
  await answer.press("Control+Enter");
  await card.locator('[data-response-state="sending"]').waitFor();
  await emit(close("a"));
  await card.waitFor({state:"detached"});
  assert.equal(await page.evaluate(()=>window.api.draft("a")),null);
  await settle(1,"answered");
  const dialog=page.getByRole("dialog");
  await dialog.getByText("出版地").waitFor();
  await dialog.getByRole("textbox").fill("凌海");
  await dialog.getByRole("button",{name:"提交"}).click();
  await settle(2,null);
  await dialog.getByRole("alert").waitFor();
  assert.equal(await dialog.getByRole("textbox").inputValue(),"凌海");
  await emit({...input,id:"c",title:"定价"});
  await page.evaluate(()=>window.api.reconcileDialogs(["c"]));
  await dialog.getByText("定价").waitFor();
  assert.equal(await dialog.getByRole("textbox").inputValue(),"");
  await dialog.getByRole("textbox").press("Escape");
  await settle(3,"unavailable");
  await dialog.waitFor({state:"detached"});
  assert.deepEqual(await history(),[
    ["a",{answers:{date:["周三交稿"]}}],["a",{answers:{date:["周四上午"]}}],["b",{value:"凌海"}],["c",{cancelled:true}],
  ]);
  assert.deepEqual(pageErrors,[]);
});
