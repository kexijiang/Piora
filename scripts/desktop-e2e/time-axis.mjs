import assert from "node:assert/strict";

// The chart can scroll on its own; the surrounding page must still fit.
// Check the controls themselves, including the dates skipped by Tab.
export async function checkTimeAxis(page, dialog, narrow = false) {
  const axis = dialog().locator("[data-time-axis]");
  await axis.waitFor();
  const summary = await axis.evaluate(async root => {
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const bars = [...root.querySelectorAll("button")];
    const ticks = [...root.querySelectorAll("[data-time-labels] span")].map(n=>n.getBoundingClientRect());
    const plot = root.firstElementChild.getBoundingClientRect();
    const viewport = root.getBoundingClientRect();
    return {
      count: bars.length,
      tab: bars.map((btn,i)=>btn.tabIndex===0?i:-1).filter(i=>i>=0),
      width: Math.min(...bars.map(btn=>btn.getBoundingClientRect().width)),
      fit: viewport.left>=0 && viewport.right<=innerWidth && document.documentElement.scrollWidth<=innerWidth,
      readable: ticks.length>1 && ticks.every((tick,i)=>
        tick.left>=plot.left-1 && tick.right<=plot.right+1 && (!i || ticks[i-1].right<tick.left)),
      overflow: root.scrollWidth - root.clientWidth,
    };
  });
  assert.ok(summary.count>=28 && summary.count<=31);
  assert.equal(summary.tab.length,1);
  assert.ok(summary.fit && summary.readable, JSON.stringify(summary));
  assert.ok(summary.width >= (narrow ? 32 : 24), JSON.stringify(summary));
  if (narrow) assert.ok(summary.overflow>0);
  else assert.ok(summary.overflow<=1,"month should fit the full desktop chart "+JSON.stringify(summary));
  const buttons = axis.locator("button");
  async function active(index, focused = true) {
    const chosen = buttons.nth(index);
    assert.ok(await chosen.evaluate((el,focused)=>{
      const frame = el.closest("[data-time-axis]").getBoundingClientRect();
      const cell = el.getBoundingClientRect();
      return (!focused || document.activeElement===el) && el.tabIndex===0 &&
        cell.left>=frame.left-1 && cell.right<=frame.right+1;
    },focused),"date "+index+" must remain selected and visible");
    assert.equal(await axis.locator('button[tabindex="0"]').count(),1);
  }
  const original = summary.tab[0];
  await active(original,false);
  await buttons.nth(original).focus();
  await active(original);
  for (const [key,position] of [["Home",0],["ArrowRight",1],["End",summary.count-1],["ArrowLeft",summary.count-2]]) {
    await page.keyboard.press(key);
    await active(position);
  }
  await page.keyboard.press("Tab");
  assert.equal(await axis.evaluate(root=>root.contains(document.activeElement)),false);
  await buttons.nth(original).focus();
  await active(original);
}
