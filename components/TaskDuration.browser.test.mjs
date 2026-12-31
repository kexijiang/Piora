import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { chromium } from "playwright-core";
import { defaultRunningStatusLabels } from "../lib/running-status-labels.ts";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
test("task timer keeps elapsed time across phase changes, refresh, completion and narrow themes", { timeout: 60000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-task-duration-"));
  let browser, server;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "entry.tsx"), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {useRunningStatusLabel} from ${JSON.stringify(path.join(repo, 'hooks/useRunningStatusLabel.ts'))};
import {TaskDuration} from ${JSON.stringify(path.join(repo, "components/TaskDuration.tsx"))};
import {zhCNLocale} from ${JSON.stringify(path.join(repo, "lib/i18n/messages/zh-CN.ts"))};
function App(){
 const {label,setLabel}=useRunningStatusLabel();
 const [timing,setTiming]=React.useState(()=>JSON.parse(localStorage.getItem('timing')||'null'));
 const [phase,setPhase]=React.useState('正在思考');
 const [rate,setRate]=React.useState(null);
 const [hideSettled,setHideSettled]=React.useState(false);
 const update=value=>{localStorage.setItem('timing',JSON.stringify(value));setTiming(value)};
 const start=()=>update({commandId:crypto.randomUUID(),sessionId:'fixture',startedAt:Date.now()});
 const finish=outcome=>update({...timing,outcome,...(outcome==='interrupted'?{}:{finishedAt:Date.now()})});
 const t=key=>zhCNLocale.messages[key]||key;
 return <><input aria-label="状态文案" value={label} onChange={e=>setLabel(e.target.value)}/><nav><b>Piora</b><span>任务用时</span><button onClick={()=>document.body.classList.toggle('dark')}>主题</button></nav>
 <main><div className="user">为 Piora 添加任务总用时</div><p>任务计时现在会贯穿整个执行过程。</p><div className="tool">正在检查任务状态与计时逻辑</div><div className="spacer"/>
 <TaskDuration timing={timing} busy={!!timing&&!timing.outcome} startedAt={timing?.startedAt??null} phase={phase} tokensPerSecond={rate} hideSettled={hideSettled} t={t}/>
 <button onClick={()=>setHideSettled(value=>!value)}>回复已有总用时</button>
 <aside>{[0,29.9,30,60,60.1,80].map(rate=><button key={rate} onClick={()=>setRate(rate)}>采样 {rate}</button>)}<button onClick={()=>setRate(42.5)}>速度采样</button><button onClick={()=>setRate(7.2)}>速度变化</button><button onClick={()=>setRate(0)}>输出暂停</button><button onClick={()=>setRate(null)}>清除速度</button><button onClick={()=>setRate(NaN)}>无效速度</button><button onClick={()=>setRate(Infinity)}>无限速度</button><button onClick={()=>setRate(-1)}>负速度</button></aside>
 <div className="composer">继续这个任务…<footer>模型 · 默认 <span>↑</span></footer></div>
 <aside><button onClick={start}>开始</button><button onClick={()=>setPhase('正在执行工具：检查需要很长时间的命令输出与测试结果')}>工具</button><button onClick={()=>setPhase('正在重试 1/3')}>重试</button><button onClick={()=>setPhase('正在压缩上下文')}>压缩</button><button onClick={()=>finish('completed')}>完成</button><button onClick={()=>finish('cancelled')}>停止</button><button onClick={()=>finish('failed')}>失败</button><button onClick={()=>finish('interrupted')}>中断</button><button onClick={()=>update(null)}>切换空对话</button></aside></main></>;
}createRoot(document.getElementById('root')).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const bundle = await readFile(path.join(root, "bundle.js"));
    const html = `<!doctype html><meta charset="utf-8"><style>
html{font-size:14px}body{--bg:#fff;--bg-panel:#f7f7f8;--text:#18181b;--text-muted:#52525b;--accent:#2f6feb;--status-ready:#16a34a;--status-failed:#dc2626;--text-sm:.893rem;--text-md:1.071rem;background:var(--bg);color:var(--text);margin:0;font-family:Inter,'Microsoft YaHei',sans-serif}body.dark{--bg:#18181b;--bg-panel:#27272a;--text:#f4f4f5;--text-muted:#a1a1aa;--accent:#6c9fff}nav{padding:22px 32px;border-bottom:1px solid #8883;display:flex;gap:24px;align-items:center}nav button{margin-left:auto}main{max-width:760px;margin:30px auto;padding:0 24px}.user{margin-left:auto;width:65%;background:var(--bg-panel);padding:16px;border-radius:12px}p{margin:30px 0}.tool{padding:18px;background:var(--bg-panel);border-radius:8px;color:var(--text-muted);font-size:14px}.spacer{height:140px}.composer{border:1px solid #8885;border-radius:16px;padding:20px;color:var(--text-muted)}footer{font-size:12px;display:flex;justify-content:space-between;margin-top:50px}button{border:1px solid #8884;background:var(--bg-panel);color:var(--text);border-radius:6px;padding:7px 10px;cursor:pointer}aside{display:flex;gap:6px;flex-wrap:wrap;margin-top:20px}body.capture aside{visibility:hidden}
</style><div id="root"></div><script src="/bundle.js"></script>`;
    server = createServer((req, res) => { res.setHeader("Content-Type", req.url === "/bundle.js" ? "text/javascript" : "text/html"); res.end(req.url === "/bundle.js" ? bundle : html); });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1.5 });
    await page.clock.install({ time: new Date("2026-10-31T10:00:00Z") });
    // Only explicit runFor calls advance task time. Screenshots and slow CI
    // actions must not add real seconds between exact duration assertions.
    await page.clock.pauseAt(new Date("2026-10-31T10:05:00Z"));
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const value = page.locator("[data-task-duration-value]");
    assert.equal(await page.locator("[data-task-duration]").count(), 0);
    await page.getByRole("button", { name: "开始", exact: true }).click();
    const status = page.locator('[data-task-duration] [role="status"]');
    const originalLabel = await status.textContent();
    assert.ok(defaultRunningStatusLabels("zh-CN").includes(originalLabel));
    await page.getByLabel("状态文案").fill("正在认真思考");
    assert.equal(await status.textContent(), originalLabel, "editing the library must not change the active turn's message");
    await page.getByRole("button", { name: "开始", exact: true }).click();
    assert.equal(await status.textContent(), "正在认真思考", "the next turn samples the saved library");
    await page.reload();
    await page.getByLabel("状态文案").waitFor();
    assert.equal(await status.textContent(), "正在认真思考");
    await page.getByLabel("状态文案").fill("   ");
    assert.equal(await status.textContent(), "正在认真思考", "restoring defaults only affects subsequent turns");
    await page.getByRole("button", { name: "开始", exact: true }).click();
    assert.ok(defaultRunningStatusLabels("zh-CN").includes(await status.textContent()));
    const icon = page.locator("[data-task-running-icon]");
    await icon.waitFor();
    assert.equal(await icon.getAttribute("aria-hidden"), "true");
    assert.equal(await icon.getAttribute("width"), "24");
    const iconBounds = await icon.boundingBox();
    const coreBounds = await icon.locator("[data-task-icon-core]").boundingBox();
    assert.ok(coreBounds.width <= iconBounds.width * .65, "center mark leaves room for the orbit at the real 24px size");
    assert.ok(await icon.locator("[data-task-orbit-arc]").evaluate(el => {
      const scale = el.ownerSVGElement.getBoundingClientRect().width / el.ownerSVGElement.viewBox.baseVal.width;
      return parseFloat(getComputedStyle(el).strokeWidth) * scale >= 1;
    }), "rotating arc remains at least one rendered pixel wide");
    assert.equal(await icon.locator(".piora-task-orbit").evaluate(el => getComputedStyle(el).animationName), "piora-task-orbit");
    const dots = page.locator("[data-task-phase-activity] .piora-phase-dot");
    assert.equal(await dots.count(), 3);
    assert.deepEqual(await dots.evaluateAll(els => els.map(el => getComputedStyle(el).animationDelay)), ["0s", "0.2s", "0.4s"]);
    const dotFrames = await dots.first().evaluate(el => {
      const animation = el.getAnimations()[0];
      animation.pause(); animation.currentTime = 0;
      const first = [getComputedStyle(el).opacity, getComputedStyle(el).transform];
      animation.currentTime = 540;
      const second = [getComputedStyle(el).opacity, getComputedStyle(el).transform];
      animation.play(); return [first, second];
    });
    assert.notDeepEqual(dotFrames[0], dotFrames[1], "phase dots breathe across animation frames");
    const transforms = await icon.locator(".piora-task-orbit").evaluate(el => {
      const animation = el.getAnimations()[0];
      animation.pause(); animation.currentTime = 0;
      const first = getComputedStyle(el).transform;
      animation.currentTime = 600;
      const second = getComputedStyle(el).transform;
      animation.play();
      return [first, second];
    });
    assert.notEqual(transforms[0], transforms[1], "orbit changes across animation frames");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => [...document.querySelectorAll("[data-task-running-icon] .piora-task-orbit, [data-task-running-icon] .piora-task-breath, [data-task-running-icon] .piora-task-trace")].every(el => getComputedStyle(el).animationName === "none"));
    assert.ok(await dots.evaluateAll(els => els.every(el => getComputedStyle(el).animationName === "none")));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".piora-task-orbit")).animationName === "piora-task-orbit");
    await page.clock.runFor(65000);
    assert.equal(await value.innerText(), "1:05");
    const speed = page.locator("[data-task-token-speed]");
    const durationBar = page.locator("[data-task-duration]");
    const summaryRow = page.locator(".piora-task-summary");
    const readGeometry = async () => ({
      bar: await durationBar.boundingBox(),
      summary: await summaryRow.boundingBox(),
      status: await status.boundingBox(),
    });
    const assertNoShift = (before, after, context) => {
      assert.ok(Math.abs(before.bar.height - after.bar.height) <= 0.5, `${context}: bar height shifted (${before.bar.height} -> ${after.bar.height})`);
      assert.ok(Math.abs(before.summary.y - after.summary.y) <= 0.5, `${context}: summary y shifted (${before.summary.y} -> ${after.summary.y})`);
      assert.ok(Math.abs(before.summary.height - after.summary.height) <= 0.5, `${context}: summary height shifted (${before.summary.height} -> ${after.summary.height})`);
      assert.ok(Math.abs(before.summary.width - after.summary.width) <= 0.5, `${context}: summary width shifted (${before.summary.width} -> ${after.summary.width})`);
      assert.ok(Math.abs(before.status.y - after.status.y) <= 0.5, `${context}: status y shifted (${before.status.y} -> ${after.status.y})`);
    };
    assert.equal(await speed.count(), 0, "no invented speed before a server sample");
    const desktopBeforeSpeed = await readGeometry();
    for (const [button, expected] of [["速度采样", "≈42.5 t/s"], ["速度变化", "≈7.2 t/s"], ["输出暂停", "≈0.0 t/s"]]) {
      await page.getByRole("button", { name: button, exact: true }).click();
      assert.equal(await speed.innerText(), expected);
      assert.equal(await value.innerText(), "1:05", "speed updates preserve total elapsed time");
      assertNoShift(desktopBeforeSpeed, await readGeometry(), `desktop ${button}`);
    }
    for (const button of ["清除速度", "无效速度", "无限速度", "负速度"]) {
      await page.getByRole("button", { name: button, exact: true }).click();
      assert.equal(await speed.count(), 0);
      assertNoShift(desktopBeforeSpeed, await readGeometry(), `desktop ${button}`);
    }
    for (const name of ["工具", "重试", "压缩"]) {
      await page.getByRole("button", { name, exact: true }).click();
      assert.equal(await value.innerText(), "1:05", `${name} preserves total elapsed`);
    }
    await page.reload(); await value.waitFor();
    assert.equal(await value.innerText(), "1:05");
    await page.clock.runFor(89000);
    assert.equal(await value.innerText(), "2:34");
    await page.getByRole("button", { name: "速度采样", exact: true }).click();
    assert.equal(await speed.innerText(), "≈42.5 t/s");
    const checkCenteredSpeed = async () => {
      const bounds = await speed.evaluate(el => {
        const item = el.getBoundingClientRect(), line = el.closest("[data-task-duration]").getBoundingClientRect();
        const style = getComputedStyle(el);
        return { delta: Math.abs((item.left + item.right - line.left - line.right) / 2), background: style.backgroundColor, border: style.borderTopWidth };
      });
      assert.ok(bounds.delta <= 1, "speed stays at the center of the entire line");
      assert.notEqual(bounds.background, "rgba(0, 0, 0, 0)", "speed has a visible solid label background");
      assert.equal(bounds.border, "0px");
    };
    await checkCenteredSpeed();
    const readSpeedFontSizes = () => speed.evaluate(el => [...el.children].map(child => parseFloat(getComputedStyle(child).fontSize)));
    const originalFontSizes = await readSpeedFontSizes();
    await page.locator("html").evaluate(el => el.style.fontSize = "18px");
    const enlargedFontSizes = await readSpeedFontSizes();
    for (let index = 0; index < originalFontSizes.length; index++) {
      assert.ok(Math.abs(enlargedFontSizes[index] / originalFontSizes[index] - 18 / 14) < .01, "speed number and unit follow the user font scale");
    }
    await checkCenteredSpeed();
    await page.locator("html").evaluate(el => el.style.removeProperty("font-size"));
    const elapsedBounds = await value.boundingBox();
    const phaseBounds = await page.locator("[data-task-duration-phase]").boundingBox();
    const speedBounds = await speed.boundingBox();
    assert.ok(phaseBounds.x > elapsedBounds.x + elapsedBounds.width, "phase follows the elapsed time");
    assert.ok(phaseBounds.x + phaseBounds.width < speedBounds.x, "phase stays on the left of centered speed");
    assert.ok(Math.abs(phaseBounds.y - elapsedBounds.y) < 5, "phase remains on the same line at desktop width");
    // Even when the accent matches the panel, the speed remains legible.
    const checkSpeedContrast = async () => {
      const contrast = await speed.evaluate(el => {
        const style = getComputedStyle(el);
        const luminance = value => {
          const channels = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
          return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
        };
        const a = luminance(style.color), b = luminance(style.backgroundColor);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
      assert.ok(contrast >= 4.5, `speed text contrast ${contrast} must remain readable`);
    };
    await page.locator("body").evaluate(el => el.style.setProperty("--accent", "var(--bg-panel)"));
    await checkSpeedContrast();
    await page.locator("body").evaluate(el => el.style.removeProperty("--accent"));
    const artifacts = path.join(repo, ".verification/task-duration"); await mkdir(artifacts, { recursive: true });
    for (const dark of [false, true]) {
      await page.locator("body").evaluate((body, dark) => body.classList.toggle("dark", dark), dark);
      for (const [rate, band, background] of [[0, "red", "rgb(185, 28, 28)"], [29.9, "red", "rgb(185, 28, 28)"], [30, "yellow", "rgb(250, 204, 21)"], [60, "yellow", "rgb(250, 204, 21)"], [60.1, "green", "rgb(21, 128, 61)"], [80, "green", "rgb(21, 128, 61)"]]) {
        await page.getByRole("button", { name: `采样 ${rate}`, exact: true }).click();
        assert.equal(await speed.getAttribute("data-speed-band"), band, `${rate} t/s uses ${band}`);
        assert.equal(await speed.innerText(), `≈${rate.toFixed(1)} t/s`);
        assert.equal(await speed.evaluate(el => getComputedStyle(el).backgroundColor), background);
        assert.ok(await speed.locator("span").last().evaluate(el => getComputedStyle(el).opacity === "1"), "unit retains the same contrast as the speed number");
        await checkSpeedContrast();
        await checkCenteredSpeed();
        if (!dark && [29.9, 60, 80].includes(rate)) await speed.screenshot({ path: path.join(artifacts, `speed-${band}.png`) });
      }
    }
    await page.locator("body").evaluate(body => body.classList.remove("dark"));
    await page.getByRole("button", { name: "速度采样", exact: true }).click();
    await page.locator("body").evaluate(body => body.classList.add("capture"));
    await page.screenshot({ path: path.join(artifacts, "running-light.png") });
    await page.locator("[data-task-duration]").screenshot({ path: path.join(artifacts, "speed-centered-light.png") });
    await page.locator("body").evaluate(body => body.classList.remove("capture"));
    await page.getByRole("button", { name: "完成", exact: true }).click();
    await page.clock.runFor(60000);
    assert.equal(await value.innerText(), "2:34");
    assert.equal(await page.locator("[data-task-duration]").getAttribute("data-state"), "completed");
    assert.equal(await speed.count(), 0, "terminal tasks hide the last live estimate");
    assert.equal(await icon.count(), 0, "completed tasks remove the animated icon");
    assert.equal(await dots.count(), 0, "completed tasks remove phase motion");
    await page.getByRole("button", { name: "回复已有总用时", exact: true }).click();
    assert.equal(await page.locator("[data-task-duration]").count(), 0, "completed timer moves out of the composer when the reply owns it");
    await page.getByRole("button", { name: "回复已有总用时", exact: true }).click();
    await page.reload(); await value.waitFor();
    assert.equal(await value.innerText(), "2:34");
    for (const [label, outcome] of [["停止", "cancelled"], ["失败", "failed"], ["中断", "interrupted"]]) {
      await page.getByRole("button", { name: "开始", exact: true }).click();
      await page.clock.runFor(4000);
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.clock.runFor(10000);
      assert.equal(await page.locator("[data-task-duration]").getAttribute("data-state"), outcome);
      assert.equal(await icon.count(), 0, "cancelled and failed tasks remove the animated icon");
      assert.equal(await value.innerText(), outcome === "interrupted" ? "用时未记录" : "4s");
    }
    await page.getByRole("button", { name: "开始", exact: true }).click();
    await page.clock.runFor(3723000);
    assert.equal(await value.innerText(), "1:02:03");
    await page.getByRole("button", { name: "工具", exact: true }).click();
    await page.getByRole("button", { name: "主题", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 750 });
    await page.getByRole("button", { name: "清除速度", exact: true }).click();
    const narrowBeforeSpeed = await readGeometry();
    await page.getByRole("button", { name: "速度采样", exact: true }).click();
    assert.equal(await speed.innerText(), "≈42.5 t/s");
    assertNoShift(narrowBeforeSpeed, await readGeometry(), "narrow 390px speed appear");
    await checkSpeedContrast();
    await checkCenteredSpeed();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator("[data-task-duration-phase]").evaluate(el => el.scrollWidth > el.clientWidth), "long phase is ellipsized");
    await page.locator("body").evaluate(body => body.classList.add("capture"));
    await page.screenshot({ path: path.join(artifacts, "running-dark-narrow.png") });
    await page.locator("body").evaluate(body => body.classList.remove("capture"));
    await page.setViewportSize({ width: 320, height: 750 });
    await checkCenteredSpeed();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "speed wraps on small screens without overflow");
    await page.getByRole("button", { name: "切换空对话", exact: true }).click();
    assert.equal(await page.locator("[data-task-duration]").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("piora-task-duration-"));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
