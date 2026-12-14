import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFixture,fixtureUrl } from "../scripts/fixtures/react-page.mjs";

const source=String.raw`
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider,useI18n } from "@/hooks/useI18n";

function View() {
  const {locale,setLocale,t}=useI18n();
  return <main>
    <button onClick={()=>setLocale("en")}>English</button>
    <button onClick={()=>setLocale("zh-CN")}>简体中文</button>
    <p data-locale={locale}>{t("settings.back")}</p>
  </main>;
}
createRoot(document.getElementById("root")).render(<StrictMode><I18nProvider><View/></I18nProvider></StrictMode>);
`;

test("an explicit language switch survives reload during the lazy chunk, but a failure or newer selection cancels it",
  {timeout:90000},async t=>{
    const {page,pageErrors}=await createBrowserFixture(t,source);
    const pick=name=>page.getByRole("button",{name,exact:true}).click();
    const verify=async (locale,label)=>{
      await page.locator('[data-locale="'+locale+'"]').filter({hasText:label}).waitFor({timeout:7000});
      assert.equal(await page.evaluate(()=>document.documentElement.lang),locale);
      assert.equal(await page.evaluate(()=>localStorage.getItem("pi-locale")),locale);
    };
    let requests=0,behavior="allow",gate,entered;
    await page.route("**/*.js",async route=>{
      const file=new URL(route.request().url()).pathname;
      if (!file.includes("i18n_messages_en")) return route.fallback();
      requests++;
      const mode=behavior;
      behavior="allow";
      entered?.();
      if (mode==="fail") return route.abort("failed");
      if (mode==="hold") await gate;
      return route.fallback();
    });
    const hold=async()=>{
      let release;
      gate=new Promise(resolve=>{ release=resolve; });
      const requested=new Promise(resolve=>{ entered=resolve; });
      behavior="hold";
      await pick("English");
      await requested;
      return release;
    };
    // This fixture seeds zh-CN before each document. No pending intent is
    // written by the test, and the durable locale must stay unchanged on error.
    await page.goto(fixtureUrl);
    await verify("zh-CN","返回 Piora");
    assert.equal(requests,0);
    const release=await hold();
    assert.equal(await page.evaluate(()=>localStorage.getItem("pi-locale")),"zh-CN");
    try {
      await page.reload({waitUntil:"domcontentloaded"});
    } finally { release(); }
    await verify("en","Back to Piora");
    assert.equal(requests,2);
    await pick("简体中文");
    await verify("zh-CN","返回 Piora");

    await page.reload();
    await verify("zh-CN","返回 Piora");
    const cancelled=await hold();
    const settled=page.waitForResponse(r=>r.url().includes("i18n_messages_en"));
    await pick("简体中文");
    cancelled();
    assert.ok((await settled).ok());
    await page.waitForLoadState("networkidle");
    await verify("zh-CN","返回 Piora");
    await page.reload();
    await verify("zh-CN","返回 Piora");
    assert.equal(requests,3);

    behavior="fail";
    const failed=page.waitForEvent("requestfailed",r=>r.url().includes("i18n_messages_en"));
    await pick("English");
    await failed;
    await page.waitForLoadState("networkidle");
    await verify("zh-CN","返回 Piora");
    await page.reload();
    await verify("zh-CN","返回 Piora");
    assert.equal(requests,4);
    await pick("English");
    await verify("en","Back to Piora");
    assert.equal(requests,5);
    assert.deepEqual(pageErrors,[]);
  });
