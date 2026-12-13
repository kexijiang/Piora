import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFixture, fixtureUrl } from "../../scripts/fixtures/react-page.mjs";

const harness=String.raw`
import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {ExtensionDialog} from "@/components/ExtensionUi";
import {I18nProvider,useI18n} from "@/hooks/useI18n";
import {registerAbortHandler,useGlobalKeyboardShortcuts} from "@/hooks/useKeyboardShortcuts";

function Fixture(){
  const [request,set]=useState(null);
  const {setLocale}=useI18n();
  useGlobalKeyboardShortcuts();
  useEffect(()=>{
    window.record={aborts:0,answers:[]};
    window.show=set;
    registerAbortHandler(()=>window.record.aborts++);
    return ()=>registerAbortHandler(null);
  },[]);
  return <>
    <button onClick={()=>setLocale("en")}>English</button>
    <div data-chat-surface="A" style={{position:"relative",height:"calc(100dvh - 44px)"}}>
      <textarea aria-label="Draft"/>
      {request && <ExtensionDialog request={request} onRespond={(item,response)=>{
        window.record.answers.push([item.id,response]);set(null);
      }}/>}
    </div>
    <dialog onKeyDown={e=>e.stopPropagation()}><button id="over">Close with Escape</button></dialog>
  </>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><Fixture/></I18nProvider>);
`;

test("chat approvals keep long targets visible, isolate Escape, and scope each decision to the correct request", {timeout:90000},async t=>{
  const {page,pageErrors}=await createBrowserFixture(t,harness,["components/tool-approval/review.module.css"]);
  const prompt=page.locator("[data-tool-approval]");
  const button=name=>prompt.getByRole("button",{name,exact:true});
  const state=()=>page.evaluate(()=>window.record);
  await page.goto(fixtureUrl);
  await page.waitForFunction(()=>!!window.show);
  const reason='Check all rows.\n\n{"command":"untrusted explanation"}';
  const path="C:\\notes\\"+"folder/".repeat(15)+"x.md";
  const content="x".repeat(16080)+"\nfinal\u202eTAIL";
  const data={tool:"write",description:"Create text",source:"builtin",cwd:"C:\\notes",
    args:{path,content,token:"[REDACTED]"},evidence:[{path,exists:false}]};
  const request={id:"first",method:"confirm",title:"write",toolApproval:true,
    message:reason+"\n\n"+JSON.stringify(data,null,2),
    approvalLayout:{version:1,contextOffset:reason.length+2,tool:"write",reviewer:{model:"fixture/r",risk:"high"}}};
  const show=override=>page.evaluate(req=>window.show(req),{...request,...override});
  await page.setViewportSize({width:360,height:620});
  const editor=page.getByRole("textbox",{name:"Draft"});
  await editor.fill("未发送");
  await show({});
  await button("允许本次").waitFor();
  assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
  await prompt.getByText("高风险",{exact:true}).waitFor();
  await prompt.getByText("fixture/r",{exact:true}).waitFor();
  await prompt.getByText(/部分内容已隐藏/).waitFor();
  await prompt.getByText(/包含不可见字符/).waitFor();
  const args=prompt.locator("[data-approval-argument]");
  assert.equal(await args.count(),3);
  assert.equal(await args.first().locator("dd").textContent(),path);
  assert.equal(await args.nth(1).locator("dd").textContent(),content.replace("\u202e","⟨U+202E⟩"));
  assert.equal(await prompt.locator("[data-approval-command]").count(),0);
  assert.equal(await prompt.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);

  await button("完全访问…").click();
  await page.waitForFunction(()=>document.activeElement?.textContent==="返回核对");
  await page.evaluate(()=>document.querySelector("dialog").showModal());
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({state:"hidden"});
  await button("开启完全访问并设为默认").waitFor();
  await page.keyboard.press("Escape");
  await button("允许本次").waitFor();
  assert.deepEqual(await state(),{aborts:0,answers:[]});
  await button("完全访问…").click();
  await button("开启完全访问并设为默认").waitFor();
  await show({id:"second",approvalLayout:undefined,message:"Original prompt text"});
  await prompt.locator("[data-approval-fallback]").filter({hasText:"Original prompt text"}).waitFor();
  assert.equal(await button("开启完全访问并设为默认").count(),0);
  await button("允许本次").click();
  await prompt.waitFor({state:"hidden"});
  assert.deepEqual(await state(),{aborts:0,answers:[["second",{confirmed:true}]]});
  await page.getByText("English",{exact:true}).click();
  await show({id:"third"});
  await button("Full access…").click();
  await button("Back to review").click();
  await button("Full access…").click();
  assert.equal((await state()).answers.length,1);
  // Only the fixture's callback is connected. No real grant is persisted.
  await button("Enable full access and use as default").click();
  await prompt.waitFor({state:"hidden"});
  await show({id:"fourth"});
  await button("Allow once").focus();
  await page.keyboard.press("Escape");
  await prompt.waitFor({state:"hidden"});
  await show({id:"business",toolApproval:false,message:"Simple business question"});
  await page.getByText("Simple business question").waitFor();
  assert.equal(await prompt.count(),0);
  await page.getByRole("button",{name:"Confirm",exact:true}).click();
  assert.deepEqual((await state()).answers,[["second",{confirmed:true}],["third",{value:"full"}],
    ["fourth",{cancelled:true}],["business",{confirmed:true}]]);
  assert.equal((await state()).aborts,0);
  await page.getByText("English",{exact:true}).focus();
  await page.keyboard.press("Escape");
  assert.equal((await state()).aborts,1);
  assert.equal(await editor.inputValue(),"未发送");
  assert.deepEqual(pageErrors,[]);
});
