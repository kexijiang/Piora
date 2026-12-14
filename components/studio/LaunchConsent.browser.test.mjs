import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFixture,fixtureUrl } from "../../scripts/fixtures/react-page.mjs";

const source=String.raw`
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import Studio from "@/components/studio/Studio";

createRoot(document.getElementById("root")).render(
  <StrictMode><I18nProvider>
    <Studio request={{appId:"local-app"}} sessions={[]} close={()=>{}} />
  </I18nProvider></StrictMode>
);
`;

test("dismissing the saved notice does not absorb the first agent consent click or carry consent across revisions",
  {timeout:90000},async t=>{
    const {page,pageErrors}=await createBrowserFixture(t,source,[
      "components/studio/ui.module.css","components/studio/layout.module.css",
    ]);
    const post=[];
    let app={
      id:"local-app",revision:1,pinned:false,archived:false,updated:1000,
      spec:{title:"审核说明",icon:"spark",description:"核验",
        fields:[{kind:"text",name:"目标",required:true}],
        steps:[{kind:"agent",title:"检查",text:"请复核 {{目标}}",checks:["npm run lint"]}]},
      binding:{project:"C:\\Project",language:"zh-CN",strategy:"default",budget:5,sources:[]},
    };
    await page.route("**/api/studio**",async route=>{
      const request=route.request();
      if (request.method()==="POST") {
        const body=request.postDataJSON();
        post.push(body.action);
        if (body.action!=="app.save") return route.fulfill({status:404,json:{error:"unexpected"}});
        app={...app,revision:app.revision+1,updated:Date.now(),spec:body.spec};
        return route.fulfill({json:app});
      }
      return route.fulfill({json:{
        apps:[app],sources:[],rules:[],runs:[],open:[],identities:[],desktop:true,phone:"off",today:{attention:0},
      }});
    });
    page.setDefaultTimeout(6000);
    await page.goto(fixtureUrl);
    const button=name=>page.getByRole("button",{name,exact:true});
    const consent=page.getByRole("checkbox",{name:/我已核对步骤/});
    const submit=page.locator("[data-run-app]");
    const saved=page.getByText(/^已保存 · 审核说明 v/);
    const revise=async()=>{
      await button("编辑应用").click();
      await page.locator("[data-save-app]").click();
      await saved.waitFor();
      await submit.waitFor();
      await page.locator('[data-page="app"] header').getByText(new RegExp("v"+app.revision+" ·")).first().waitFor();
      assert.ok(await consent.isVisible());
      assert.equal(await consent.isChecked(),false);
      assert.ok(await submit.isDisabled());
      await page.getByLabel("目标",{exact:true}).fill("校样");
      assert.equal(await saved.count(),1);
    };
    await revise();
    await consent.check();
    assert.ok(await consent.isChecked());
    assert.ok(await submit.isEnabled());
    assert.equal(await saved.count(),0);
    await revise();
    await consent.focus();
    await page.keyboard.press("Space");
    assert.ok(await consent.isChecked());
    assert.ok(await submit.isEnabled());
    assert.equal(await saved.count(),0);
    assert.deepEqual(post,["app.save","app.save"]);
    assert.deepEqual(pageErrors,[]);
  });
