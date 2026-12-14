import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";
import axe from "axe-core";

test("phone form rejects impossible counts, waits for input, and renders a literal, keyboard-readable receipt",
  { timeout: 90_000 }, async t => {
    const home = mkdtempSync(join(tmpdir(),"piora-phone-report-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = home;
    let link, runtime, browser;
    t.after(async () => {
      await browser?.close();
      await link?.close();
      await runtime?.dispose();
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
      rmSync(home,{ recursive:true, force:true, maxRetries:5 });
    });
    const jiti = createJiti(import.meta.url);
    const { write, transact } = await jiti.import("./database.ts");
    const { templates } = await jiti.import("./templates.ts");
    const { upsertApp, entries } = await jiti.import("./catalog.ts");
    const { StudioRuntime } = await jiti.import("./registry.ts");
    const { PhoneLink } = await jiti.import("./phone/server.ts");
    const { getRun } = await jiti.import("./runs.ts");
    const spec = templates("en").find(item=>item.icon==="story");
    const app = write(db=>upsertApp(db,{spec,binding:{language:"en"}}));
    const rows = () => transact(db=>entries(db,app.id));
    runtime = new StudioRuntime();
    runtime.start();
    link = new PhoneLink({ host:"127.0.0.1", apps:[{id:app.id,revision:1}], language:"en", launch:true, control:true }, runtime);
    const { url, code } = await link.start();
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless:true });
    const page = await browser.newPage({ viewport:{width:320,height:640}, isMobile:true, hasTouch:true, colorScheme:"dark" });
    const calls=[], errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>{
      const request=route.request();
      if (new URL(request.url()).origin !== new URL(url).origin) {
        errors.push("Foreign resource request");
        return route.abort();
      }
      if (request.method()==="POST" && request.postDataJSON().action==="run") calls.push("run");
      return route.continue();
    });
    const button=name=>page.getByRole("button",{name,exact:true});
    const inspect=async()=>{
      if (!await page.evaluate(()=>!!window.axe)) await page.evaluate(axe.source);
      const findings=await page.evaluate(async()=>{
        const {violations,passes}=await window.axe.run(document,{runOnly:{type:"tag",
          values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa","best-practice"]}});
        return {passed:passes.length,errors:violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),
          overflow:document.documentElement.scrollWidth>innerWidth+1};
      });
      assert(findings.passed>0);
      assert.equal(findings.overflow,false);
      assert.deepEqual(findings.errors,[]);
    };
    await page.goto(url);
    await page.getByLabel("Pairing code").fill(code);
    await button("Request pairing").tap();
    const prompt=await page.locator(".challenge").textContent();
    assert(prompt===link.status().challenge);
    link.approve(prompt);
    await button("New task").tap();
    const sheet=page.getByRole("dialog",{name:"Start a task"});
    await sheet.waitFor();
    const field=i=>sheet.locator("#field"+i);
    const title="Snow <img src=/test> & stars";
    await field(0).fill(title);
    await field(1).fill("2027-01-05");
    await field(2).fill("8000");
    await field(3).fill("7600.5");
    await field(4).fill("-35");
    await button("Start").tap();
    assert(await field(3).evaluate(el=>el.validity.stepMismatch && document.activeElement===el));
    await field(3).fill("7600");
    await button("Start").tap();
    assert(await field(4).evaluate(el=>el.validity.rangeUnderflow && document.activeElement===el));
    assert.deepEqual(calls,[]);
    await field(4).fill("35.5");
    await inspect();
    await button("Start").tap();
    const answer=page.getByLabel("Your answer");
    await answer.waitFor();
    assert.equal(rows().length,0);
    assert.equal(await page.locator("article img").count(),0);
    await inspect();
    const body="More dialogue by the bridge. ".repeat(12).trim();
    await answer.fill(body);
    await button("Reply and continue").tap();
    const report=page.locator('article .preview[data-raw="false"]');
    await report.waitFor();
    assert.equal(await report.locator(".report-title").textContent(),title);
    assert.equal(await report.locator("img,a").count(),0);
    assert.equal(await report.locator("strong").filter({hasText:/^269\.8$/}).count(),1);
    assert.equal(rows().length,1);
    const run=transact(db=>getRun(db,rows()[0].runId));
    assert.equal(run.origin,"mobile");
    assert(run.attempts.at(-1).output.includes(body));
    await inspect();
    await report.focus();
    await page.keyboard.press("End");
    await page.waitForFunction(()=>{
      const node=document.querySelector(".preview");
      return node.scrollTop>0 && node.scrollTop+node.clientHeight>=node.scrollHeight-2;
    });
    await button("View original").tap();
    assert.equal(await page.locator('article .preview[data-raw="true"]').textContent(),run.attempts.at(-1).output);
    assert.equal(await page.locator("article img").count(),0);
    await button("Read report").tap();
    assert(await report.isVisible());
    await button("Disconnect").tap();
    await page.getByRole("heading",{name:"Link closed"}).waitFor();
    assert.equal(link.status().state,"off");
    assert.deepEqual(calls,["run"]);
    assert.deepEqual(errors,[]);
  });
