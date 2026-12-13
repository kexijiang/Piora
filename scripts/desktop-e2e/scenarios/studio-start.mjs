import assert from "node:assert/strict";
import { join } from "node:path";
import { access } from "node:fs/promises";
import { studioEnvironment } from "../../studio/development.mjs";

export const studioStart = {
  id:"studio-start",
  scope:"Fresh isolated Electron using Studio preview settings on temporary ports",
  coverage:["launch to workspace","keyboard focus","first-run guide deferred to chat","restart and restore app"],
  limits:["temporary profile","no third-party account","no release package"],
  async prepare({paths,env}) {
    Object.assign(env,studioEnvironment(process.env,paths));
    env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
  },
  async run({page,step,directory,paths,restart}) {
    const dialog = () => page.locator("dialog[data-studio][open]");
    const guide = () => page.getByRole("button",{name:/^(Skip guide|跳过引导)$/});
    await step("launch-directly-to-studio",async()=>{
      assert.equal(await guide().count(),0);
      assert.equal(await dialog().locator("[data-template]").count(),3);
      await dialog().getByRole("button",{name:/^(填入示例|Try example)$/}).click();
      await dialog().locator("[data-outline-preview]").waitFor();
      assert.ok(await dialog().locator("textarea").evaluate(el=>document.activeElement===el));
      await page.keyboard.press("Tab");
      assert.equal(await dialog().evaluate(el=>el.contains(document.activeElement)),true);
      await page.screenshot({path:join(directory,"01-start.png"),animations:"disabled"});
      await dialog().locator("[data-template=pen]").click();
      await dialog().locator("[data-save-app]").click();
      await dialog().locator("[data-run-app]").waitFor();
      await access(join(paths.agent,"piora","studio","workspace.sqlite"));
    });
    await step("return-to-first-run-guide",async()=>{
      await dialog().locator("[data-studio-close]").click();
      await guide().click();
      await guide().waitFor({state:"hidden"});
      await page.locator("[data-studio-open]").click();
      await dialog().getByRole("button",{name:/写作台账|Writing ledger/}).waitFor();
    });
    await step("restart-on-saved-app",async()=>{
      page=await restart({graceful:true});
      await dialog().getByRole("button",{name:/写作台账|Writing ledger/}).waitFor();
      await page.screenshot({path:join(directory,"02-restart.png"),animations:"disabled"});
      await dialog().locator("[data-studio-close]").click();
      await page.locator("[data-studio-open]").waitFor();
      assert.equal(await guide().count(),0);
    });
  },
};
