import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFixture, fixtureUrl } from "../../scripts/fixtures/react-page.mjs";

const source = String.raw`
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { openStudio } from "@/components/studio/events";
import { StudioHost, useStudioEntrance } from "@/components/studio/Host";

function View() {
  const studio = useStudioEntrance();
  const requests = {
    sidebar: { projects: ["SECRET-path"] }, library: { section:"library" },
    draft: { draft: { text:"SECRET-draft" } },
    reply: { seed:{ text:"SECRET-reply",sessionId:"SECRET-session" } },
    pin: { appId: "SECRET-id" },
  };
  return <main>
    {Object.entries(requests).map(([name,request]) =>
      <button key={name} onClick={()=>openStudio(request)}>{name}</button>)}
    <span data-ready={studio.mounted ? "pending" : "closed"} />
    {studio.mounted && <StudioHost key={studio.id} request={studio.mounted} close={studio.close} sessions={[]}/>}
  </main>;
}
createRoot(document.getElementById("root")).render(<StrictMode><I18nProvider><View/></I18nProvider></StrictMode>);
`;

test("reloading a pending Studio entrance resumes just the section without retaining drafts, projects or identifiers",
  { timeout:90000 }, async t => {
    const { page, pageErrors } = await createBrowserFixture(t,source,["components/studio/opening.module.css"]);
    const pick = name => page.getByRole("button",{ name, exact:true }).click({timeout:5000});
    const expectClosed = async () => {
      await page.locator('[data-ready="closed"]').waitFor({state:"attached",timeout:5000});
      assert.equal(await page.locator('[role="status"]').count(),0);
      assert.equal(await page.evaluate(()=>sessionStorage.length),0);
    };
    const started = () => page.getByText("正在打开工作室…",{exact:true}).waitFor({timeout:5000});
    let attempts = 0;
    let released;
    const gate = new Promise(resolve=>{ released = resolve; });
    await page.route("**/*.js",async route => {
      if (!route.request().url().includes("components_studio_Studio_tsx")) return route.fallback();
      attempts++;
      await gate;
      return route.fallback();
    });
    // Read the previous document's session storage before the new UI consumes it.
    await page.addInitScript(()=>{ window.beforeStudio=JSON.stringify(sessionStorage); });
    await page.route("**/api/studio**", route => route.fulfill({status:503,json:{error:"fixture"}}));
    await page.goto(fixtureUrl);
    const reload = () => page.reload({waitUntil:"domcontentloaded"});
    const retained = () => page.evaluate(()=>window.beforeStudio);
    try {
      await expectClosed();
      await pick("sidebar");
      await started();
      const appearance=await page.locator("dialog[open]").evaluate(el=>({
        focus: document.activeElement?.textContent,
        shadow: getComputedStyle(el).boxShadow,
        visible: el.getBoundingClientRect().height>0 && el.getBoundingClientRect().width>0,
      }));
      assert.equal(appearance.focus,"取消");
      assert.notEqual(appearance.shadow,"none");
      assert.equal(appearance.visible,true);
      await reload();
      await started();
      assert.equal(attempts,2);
      assert.doesNotMatch(await retained(),/SECRET/);
      await pick("取消");
      await expectClosed();
      await reload();
      await expectClosed();
      assert.equal(await retained(),"{}");

      for (const name of ["draft","reply","pin"]) {
        await pick(name);
        await started();
        await reload();
        await expectClosed();
        assert.equal(await retained(),"{}",name);
      }

      await pick("library");
      await started();
      await page.keyboard.press("Escape");
      await expectClosed();
      await reload();
      await expectClosed();
      await pick("library");
      await started();
      await reload();
      await started();
      assert.match(await retained(),/library/);
    } finally { released(); }
    await page.locator("dialog[data-studio][open]").waitFor({timeout:7000});
    assert.equal(await page.locator('[data-studio-section="library"]').getAttribute("aria-current"),"page");
    await reload();
    await expectClosed();
    assert.equal(await retained(),"{}");
    assert.deepEqual(pageErrors,[]);
  });
