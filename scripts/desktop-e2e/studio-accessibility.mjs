import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioContrast } from "./studio-contrast.mjs";

// Only run in the isolated desktop fixture, after capturing the unmodified UI.
// Do not record raw HTML, screenshots of other apps or the surrounding chat.
export async function checkStudioAccess(page,directory,scene,strict) {
  assert.match(scene,/^[\w-]+$/);
  const {default:axe}=await import("axe-core");
  if (!await page.evaluate(version=>window.axe?.version===version,axe.version)) {
    await page.evaluate(axe.source);
  }
  const report=await page.evaluate(async()=>{
    const root=document.querySelector("dialog[data-studio][open]");
    if (!root) throw new Error("Studio must be open to run accessibility checks");
    const {testEngine,passes,incomplete,violations}=await window.axe.run(root,{
      runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]},
      iframes:false,
    });
    const reduce=rule=>({
      id:rule.id,impact:rule.impact,help:rule.help,
      nodes:rule.nodes.map(node=>({target:node.target,reason:node.failureSummary})),
    });
    return {engine:testEngine.version,width:innerWidth,language:root.lang || document.documentElement.lang,
      passedRules:passes.map(rule=>rule.id),manual:incomplete.map(reduce),violations:violations.map(reduce)};
  });
  report.contrast=await page.evaluate(studioContrast);
  await writeFile(join(directory,"access-"+scene+".json"),JSON.stringify(report,null,2));
  assert.ok(report.passedRules.length,"No applicable accessibility checks for "+scene);
  const failed=report.violations.map(rule=>rule.id+" ("+rule.nodes.length+")");
  assert.ok(report.contrast.measured,"No measurable Studio colors on "+scene);
  if (report.contrast.failures.length) failed.push("rendered-contrast ("+report.contrast.failures.length+")");
  if (failed.length) {
    const message="Studio accessibility "+scene+" — "+failed.join(", ");
    if (strict) throw new Error(message);
    console.warn(message);
  }
}
