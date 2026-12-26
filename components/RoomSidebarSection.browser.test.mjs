import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
let directory, browser, css;

test.before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "piora-room-sidebar-"));
  await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(directory, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
  await writeFile(path.join(directory, "entry.tsx"), `
import {useState} from 'react';import {createRoot} from 'react-dom/client';
import {I18nProvider} from '@/hooks/useI18n';import {RoomSidebarSection} from '@/components/RoomSidebarSection';import {ConfirmationHost} from '@/components/ConfirmDialog';
window.events={restored:0,done:0,selected:0};
function App(){const[key,setKey]=useState(0);const[mounted,setMounted]=useState(true);return <I18nProvider>
<button onClick={()=>setKey(k=>k+1)}>Refresh fixture</button><button onClick={()=>setMounted(v=>!v)}>Toggle fixture</button>
<input aria-label="Chat draft"/><aside style={{width:180,height:"100vh",overflow:"auto",transform:"translateZ(0)"}}>{mounted&&<RoomSidebarSection sessions={[]} selectedSessionId={null} selectedRoomId={null} activeProjectRoot="F:/fixture" initialRoomId="room" refreshKey={key} onSelectSession={session=>window.direct=session.id} onSelectRoom={(_room,restore)=>{window.events[restore?'restored':'selected']++}} onInitialRestoreDone={()=>window.events.done++}/>}</aside><ConfirmationHost/></I18nProvider>};
createRoot(document.getElementById('root')).render(<App/>);`);
  const compiler = webpack({ mode: "development", target: "web", devtool: false,
    entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } },
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
  css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
    + await readFile(path.join(repo, "components/RoomSidebarSection.module.css"), "utf8")
    + await readFile(path.join(repo, "components/SessionSidebar.module.css"), "utf8");
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
});
test.after(async () => { await browser?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function fixture(locale = "en", initialMode = "network") {
  const page = await browser.newPage({ viewport: { width: 600, height: 850 } });
  await page.addInitScript(locale => localStorage.setItem("pi-locale", locale), locale);
  // Freeze before navigation. The renderer may already be ahead of a fresh Node Date.
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 60 * 60 * 1000));
  const heldRequests = [], heldWaiters = [];
  const state = { mode: initialMode, name: "Existing group", requests: 0, held: [], errors: [], logs: [], postBodies: [],
    nextHeld: () => heldRequests.length ? Promise.resolve(heldRequests.shift()) : new Promise(resolve => heldWaiters.push(resolve)),
  };
  page.on("pageerror", error => state.errors.push(error.message));
  const firstFailure = Promise.withResolvers();
  page.on("console", message => {
    if (message.type() !== "warning") return;
    state.logs.push(message.text());
    if (message.text().includes("GET /api/rooms")) firstFailure.resolve();
  });
  await page.route("https://room-sidebar.test/**", async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/identities") {
      if (route.request().method() === "GET") return route.fulfill({ json: { identities: state.identities ?? [] } });
      const data = route.request().postDataJSON();
      (state.actions ??= []).push(data);
      if (data.action === "save") {
        const identity = { ...data.profile, id: "person", revision: 1 };
        state.identities = [identity];
        return route.fulfill({ json: { identity } });
      }
      if (data.action === "direct") return route.fulfill({ json: { session: { id: "private-" + data.key } } });
      if (data.action === "deletionPreview") {
        const target = (state.identities ?? []).find(p => p.id === data.id);
        return route.fulfill({ json: { preview: { id: target.id, name: target.name, revision: target.revision, archived: Boolean(target.archived), directCount: 2, roomCount: 1, noteCount: 1 } } });
      }
      if (data.action === "delete") {
        state.identities = (state.identities ?? []).filter(p => p.id !== data.id);
        return route.fulfill({ json: { deletedId: data.id, directSessionIds: [], roomCount: 1 } });
      }
      if (data.action === "createRoom") {
        if (state.offline) return route.fulfill({ status: 503, json: { error: "Connection lost" } });
        return route.fulfill({ json: { room: { id: "created", name: "Created", members: [], updatedAt: 2 } } });
      }
      throw new Error("Unexpected action " + data.action);
    }
    if (pathname === "/api/identities/env") {
      state.envStore ??= { identity: [], workspace: [] };
      const buildSnap = () => ({
        identityEntries: state.envStore.identity.map(e => ({ ...e, value: e.secret ? "" : e.value, maskedValue: e.secret ? "••••••••" : e.value, hasValue: Boolean(e.value) })),
        workspaceEntries: state.envStore.workspace.map(e => ({ ...e, value: e.secret ? "" : e.value, maskedValue: e.secret ? "••••••••" : e.value, hasValue: Boolean(e.value) })),
        workspaceRoot: "F:/fixture",
        workspaceLabel: "fixture",
        effective: state.envStore.identity.filter(e => e.enabled !== false).map(e => ({ key: e.key, source: "identity", secret: Boolean(e.secret), maskedValue: e.secret ? "••••••••" : e.value, expanded: false })),
        liveSessions: { identity: { total: 1, idle: 1, busy: 0 }, workspace: { total: 1, idle: 1, busy: 0 } },
      });
      if (route.request().method() === "GET") return route.fulfill({ json: buildSnap() });
      const data = route.request().postDataJSON();
      (state.envActions ??= []).push(data);
      if (data.action === "save") {
        state.envStore[data.scope] = data.entries.map(e => ({ ...e, updatedAt: Date.now() }));
        return route.fulfill({ json: buildSnap() });
      }
      if (data.action === "reveal") {
        const hit = state.envStore[data.scope].find(e => e.key === data.key);
        return route.fulfill({ json: { key: data.key, value: hit?.value ?? "" } });
      }
      if (data.action === "apply") {
        return route.fulfill({ json: { ...buildSnap(), restartedCount: 1, busyCount: 0 } });
      }
      return route.fulfill({ json: buildSnap() });
    }
    if (pathname === "/api/rooms") {
      if (route.request().method() === "POST") {
        state.postBodies.push(route.request().postDataJSON());
        return route.fulfill({ status: 409, json: { error: "Creation fixture rejected" } });
      }
      state.requests++;
      if (state.mode === "network") return route.abort("failed");
      if (state.mode === "http") return route.fulfill({ status: 503, json: { error: "Internal fixture diagnostic" } });
      if (state.mode === "json") return route.fulfill({ contentType: "application/json", body: "not-json" });
      if (state.mode === "shape") return route.fulfill({ json: { rooms: {} } });
      if (state.mode === "empty") return route.fulfill({ json: { rooms: [] } });
      if (state.mode === "hold") {
        state.held.push(route);
        if (heldWaiters.length) heldWaiters.shift()(route.request());
        else heldRequests.push(route.request());
        return;
      }
      return route.fulfill({ json: { rooms: [{ id: "room", name: state.name, updatedAt: 1, members: [] }] } });
    }
    if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(pathname))) });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}body{margin:0}</style><div id="root"></div><script src="/bundle.js"></script>` });
  });
  await page.goto("https://room-sidebar.test/");
  await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
  const section = page.getByRole("region", { name: locale === "en" ? "Groups" : "群聊", exact: true });
  const alert = section.getByRole("alert");
  const retry = () => section.getByRole("button", { name: locale === "en" ? "Retry" : "重试", exact: true });
  const refresh = () => page.getByRole("button", { name: "Refresh fixture", exact: true }).click();
  const expectPersistentFailure = async (initial = false) => {
    if (initial) await firstFailure.promise;
    else {
      const failure = page.waitForEvent("console", { predicate: msg => msg.type() === "warning" && msg.text().includes("GET /api/rooms") });
      await refresh();
      await failure;
    }
    assert.equal(await alert.count(), 0, "a transient failure retries silently");
    await page.clock.runFor(1000);
    await alert.waitFor();
  };
  return { page, state, section, alert, retry, refresh, expectPersistentFailure };
}

test("pick a starter, create inline, filter and retry one group; return to a private chat without touching the original draft", { timeout: 60000 }, async () => {
  const { page, state } = await fixture("zh-CN", "ok");
  try {
    await page.clock.resume();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addStyleTag({ content: await readFile(path.join(repo, "components/identities/IdentityPanel.module.css"), "utf8") });
    const directory = page.getByRole("button", { name: "智能体", exact: true });
    const dialog = page.getByRole("dialog");
    const choose = name => typeof name === "string" ? dialog.getByRole("button", { name, exact: true })
      : dialog.locator("[data-identity-row]").and(dialog.getByRole("button", { name }));
    await page.getByLabel("Chat draft").fill("unsent");
    await directory.click();
    await choose(/阿码/).waitFor();
    assert.equal(state.actions, undefined);
    await choose("新建群聊").click();
    const search = dialog.getByRole("searchbox");
    await search.fill("小研");
    await search.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    assert.equal(await choose(/小研/).getAttribute("aria-pressed"), "false");
    assert.equal(await search.inputValue(), "小研");
    await search.press("ArrowDown");
    assert.equal(await choose(/小研/).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("ArrowUp");
    assert.equal(await search.evaluate(el => el === document.activeElement), true);
    await search.press("Enter");
    await dialog.getByText("已选 1").waitFor();
    assert.equal(await search.inputValue(), "");
    assert.equal(await choose("取消选择 小研").count(), 1);
    await choose(/小研/).click();
    assert.equal(await choose("取消选择 小研").count(), 0);
    await choose(/阿码/).click();
    await search.fill("小满");
    await choose("用这个名字新建").waitFor();
    await search.press("Enter");
    assert.equal(await dialog.getByLabel("名字").inputValue(), "小满");
    await choose("取消").click();
    await search.press("Escape");
    assert.equal(await search.inputValue(), "");
    assert.equal(await choose(/阿码/).getAttribute("aria-pressed"), "true");
    await choose("新建").click();
    assert.equal(await choose("保存并选中").isDisabled(), true);
    await dialog.getByLabel("名字").fill("小满");
    await choose("保存并选中").click();
    await dialog.getByText("已选 2").waitFor();
    assert.equal(await choose(/阿码/).getAttribute("aria-pressed"), "true");
    assert.equal(await choose(/小满/).getAttribute("aria-pressed"), "true");
    assert.equal(await dialog.getByRole("combobox").count(), 0);
    await dialog.getByRole("searchbox").fill("复核");
    await choose(/小审/).waitFor();
    assert.equal(await choose(/阿码/).count(), 0);
    await page.setViewportSize({ width: 355, height: 575 });
    const expectScale = async size => {
      // Reduced motion still uses a 0.01ms CSS transition. An immediate read
      // can see the previous frame even though --ui-font-size is already set.
      await page.waitForFunction(px => getComputedStyle(document.documentElement).fontSize === px
        && !document.getAnimations().some(a => a instanceof CSSTransition && a.transitionProperty === "font-size"),
      size + "px", { timeout: 5000 });
      assert.equal(await search.evaluate(el => parseFloat(getComputedStyle(el).fontSize)), size);
      assert.ok(await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.scrollWidth <= el.clientWidth && rect.left >= 0 && rect.right <= innerWidth
          && rect.top >= 0 && rect.bottom <= innerHeight;
      }), "group picker stays inside the narrow viewport at " + size + "px");
    };
    await expectScale(14);
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-font-size", "20px"));
    await expectScale(20);
    await page.evaluate(() => document.documentElement.style.removeProperty("--ui-font-size"));
    await expectScale(14);
    state.offline = true;
    await choose("发起群聊").click();
    await dialog.getByRole("alert").waitFor();
    state.offline = false;
    await choose("发起群聊").click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(state.actions.map(a => a.action), ["save", "createRoom", "createRoom"]);
    assert.equal(state.actions[1].clientCreationId, state.actions[2].clientCreationId);
    assert.deepEqual(state.actions[2].keys, ["starter:engineer", "person"]);
    assert.equal(state.actions[2].cwd, "F:/fixture");
    assert.equal(await page.evaluate(() => window.events.selected), 1);
    await directory.click();
    await choose("小满 通用助手").click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.direct), "private-person");
    assert.equal(await page.getByLabel("Chat draft").inputValue(), "unsent");
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("new group keeps selected people, search and both creation paths accessible across sizes", async () => {
  const { page, state, section } = await fixture("zh-CN", "ok");
  try {
    await page.clock.resume();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addStyleTag({ content: await readFile(path.join(repo, "components/identities/IdentityPanel.module.css"), "utf8") });
    await page.setViewportSize({ width: 900, height: 810 });
    const open = section.getByRole("button", { name: "新建群聊", exact: true });
    assert.ok(await open.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), "new group is directly reachable before hovering the section");
    await open.click();
    const dialog = page.getByRole("dialog", { name: "新建群聊" });
    const search = dialog.getByRole("searchbox");
    const start = dialog.getByRole("button", { name: "发起群聊" });
    const advanced = dialog.getByRole("button", { name: "高级建群" });
    const people = dialog.locator("[data-identity-row]");
    await people.first().waitFor();
    assert.equal(await start.isDisabled(), true);
    const top = (await search.boundingBox()).y;
    for (const name of ["阿码", "小研"]) await people.filter({ hasText: name }).click();
    const picked = dialog.getByRole("group", { name: "已选" });
    assert.equal(await picked.getByRole("button").count(), 2);
    assert.ok(await start.isEnabled());
    assert.equal((await search.boundingBox()).y, top, "adding people doesn't move the search box");
    await page.mouse.move(1, 1);
    for (const [width, height, dark] of [[900, 810, false], [390, 720, true], [320, 570, false]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
      for (const target of [start, advanced, search, picked.getByRole("button").last()]) {
        assert.ok(await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
            el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), `creation controls should be visible at ${width}px`);
      }
      if (process.env.PIORA_ROOM_SNAPSHOTS) {
        await dialog.screenshot({ path: path.join(process.env.PIORA_ROOM_SNAPSHOTS, `new-group-${width}.png`) });
      }
    }
    await picked.getByRole("button", { name: "取消选择 小研" }).click();
    assert.equal(await people.filter({ hasText: "小研" }).getAttribute("aria-pressed"), "false");
    // The fixed heading and footer must leave room for a whole control after scrolling.
    await page.setViewportSize({ width: 480, height: 320 });
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-font-size", "24px"));
    const reachable = async target => {
      await target.scrollIntoViewIfNeeded();
      assert.ok(await target.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return [rect.top + 3, rect.bottom - 3].every(y => el.contains(document.elementFromPoint(x, y)));
      }), "control is visible from top to bottom in the short window");
    };
    await reachable(people.filter({ hasText: "小研" }));
    await advanced.click();
    const setup = page.getByRole("dialog", { name: "高级建群" });
    await setup.waitFor();
    await reachable(setup.locator("textarea").first());
    await setup.getByRole("button", { name: "添加成员" }).click();
    await reachable(setup.locator("textarea").last());
    await setup.locator("textarea").last().fill("核对交互需求，整理验证结果。");
    await setup.getByRole("button", { name: "取消", exact: true }).click();
    await setup.waitFor({ state: "hidden" });
    assert.equal(state.actions, undefined, "opening advanced setup must not create a room");
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("six avatar choices have distinct shapes and retain the selected tone in the directory", async () => {
  const { page, state } = await fixture("zh-CN", "empty");
  try {
    await page.clock.resume();
    await page.setViewportSize({ width: 355, height: 650 });
    await page.addStyleTag({ content: await readFile(path.join(repo, "components/identities/IdentityPanel.module.css"), "utf8") });
    const launcher = page.getByRole("button", { name: "智能体", exact: true });
    const dialog = page.getByRole("dialog");
    await launcher.click();
    await dialog.getByRole("button", { name: "新建", exact: true }).click();
    const picker = dialog.getByRole("group", { name: "选择头像" });
    await picker.waitFor();
    const shapes = icons => icons.evaluateAll(elements => elements.map(svg =>
      Array.from(svg.querySelectorAll("path"), path => path.getAttribute("d")).join(" ")));
    const icons = picker.locator("button > svg[aria-hidden=true]");
    const choices = await shapes(icons);
    assert.equal(choices.length, 6);
    assert.equal(new Set(choices).size, 6, "each tone is identifiable without its color");
    assert.ok(await icons.evaluateAll(elements => elements.every(svg => {
      const box = svg.getBoundingClientRect();
      const references = svg.outerHTML.matchAll(/url\(#([^)]+)\)/g);
      return box.width > 0 && box.width === box.height && box.left >= 0 && box.right <= innerWidth
        && Array.from(references, ([, id]) => svg.contains(document.getElementById(id))).every(Boolean);
    })), "each icon fits on screen and resolves paint references inside its own SVG");
    const graphite = picker.getByRole("button", { name: "石墨" });
    await graphite.press("Space");
    assert.equal(await graphite.getAttribute("aria-pressed"), "true");
    assert.equal(await picker.locator("button[aria-pressed=true]").count(), 1);
    const selected = await shapes(graphite.locator("svg"));
    await dialog.getByLabel("名字").fill("小行星");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    const saved = dialog.getByRole("button", { name: /^小行星 / });
    await saved.waitFor();
    assert.equal(state.actions[0].profile.tone, "graphite");
    assert.deepEqual(await shapes(saved.locator("svg").first()), selected);
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("empty group text and add icon align with the group heading", async () => {
  const { page, section } = await fixture("zh-CN", "empty");
  try {
    const header = section.getByRole("button", { name: "群聊", exact: true });
    const empty = section.getByRole("button", { name: "组建团队，一起完成工作", exact: true });
    await empty.waitFor();
    const textLeft = locator => locator.evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button.firstChild);
      return range.getBoundingClientRect().left;
    });
    assert.ok(Math.abs(await textLeft(header) - await textLeft(empty)) <= 1);
    const headerIcon = await section.getByRole("button", { name: "新建群聊", exact: true }).locator("svg").boundingBox();
    const emptyIcon = await empty.locator("svg").boundingBox();
    assert.ok(Math.abs((headerIcon.x + headerIcon.width / 2) - (emptyIcon.x + emptyIcon.width / 2)) <= 1);
    await empty.click();
    await page.getByRole("dialog").waitFor();
  } finally {
    await page.close();
  }
});

for (const locale of ["en", "zh-CN"]) {
  test(`group sidebar recovers from failures and isolates creation errors (${locale})`, { timeout: 90000 }, async () => {
    const { page, state, section, alert, retry, expectPersistentFailure } = await fixture(locale);
    try {
      await expectPersistentFailure(true);
      assert.match(await alert.innerText(), locale === "en" ? /Couldn’t refresh groups/ : /群聊加载失败/);
      assert.doesNotMatch(await section.innerText(), /TypeError|Failed to fetch|Internal fixture/);
      assert.equal(await section.getByRole("button", { name: locale === "en" ? "Build a team and get work done" : "组建团队，一起完成工作" }).count(), 0);
      assert.ok(state.logs.some(message => message.includes("GET /api/rooms")));
      assert.deepEqual(await page.evaluate(() => window.events), { restored: 0, done: 0, selected: 0 });
      await page.getByLabel("Chat draft").fill("Keep my draft");
      state.mode = "hold";
      await retry().click();
      const retrying = section.getByRole("button", { name: locale === "en" ? "Retrying…" : "正在重试…", exact: true });
      await retrying.waitFor();
      assert.equal(await retrying.isDisabled(), true);
      await page.clock.runFor(5000);
      assert.equal(state.requests, 3, "polling does not overlap a manual retry after two failures");
      state.mode = "ok";
      await state.held.shift().fulfill({ json: { rooms: [{ id: "room", name: state.name, updatedAt: 1, members: [] }] } });
      await alert.waitFor({ state: "detached" });
      await section.getByRole("button", { name: /Existing group/ }).first().click();
      assert.deepEqual(await page.evaluate(() => window.events), { restored: 1, done: 1, selected: 1 });
      assert.equal(await page.getByLabel("Chat draft").inputValue(), "Keep my draft");

      for (const mode of ["http", "json", "shape"]) {
        state.mode = mode; await expectPersistentFailure();
        assert.equal(await section.getByRole("button", { name: /Existing group/ }).first().isVisible(), true, "failures retain cached groups");
        assert.doesNotMatch(await alert.innerText(), /Internal fixture|JSON|TypeError/);
        state.mode = "ok"; await retry().click(); await alert.waitFor({ state: "detached" });
      }

      state.mode = "network"; await expectPersistentFailure();
      const toggle = section.locator("button[aria-expanded]");
      await toggle.click(); assert.equal(await alert.count(), 0, "collapsed groups hide the failure too");
      await toggle.click(); await alert.waitFor();
      if (process.env.PIORA_BROWSER_EVIDENCE_DIR) {
        await mkdir(process.env.PIORA_BROWSER_EVIDENCE_DIR, { recursive: true });
        await section.screenshot({ path: path.join(process.env.PIORA_BROWSER_EVIDENCE_DIR, `room-sidebar-${locale}.png`) });
      }
      await section.getByRole("button", { name: locale === "en" ? "Dismiss group loading notice" : "关闭群聊加载提示", exact: true }).click();
      await page.clock.runFor(5000);
      assert.equal(await alert.count(), 0, "repeated failure does not reopen a dismissed notice");
      state.mode = "ok"; state.name = "Recovered automatically";
      await page.clock.runFor(5000);
      await section.getByRole("button", { name: /Recovered automatically/ }).first().waitFor();
      state.mode = "network"; await expectPersistentFailure();
      state.mode = "ok";
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await alert.waitFor({ state: "detached" });

      state.mode = "network"; await expectPersistentFailure();
      await page.setViewportSize({ width: 1180, height: 850 });
      await section.locator("button[aria-expanded]").first().hover();
      await section.getByRole("button", { name: locale === "en" ? "New group" : "新建群聊", exact: true }).click();
      const dialog = page.getByRole("dialog");
      assert.equal(await dialog.evaluate(element => element.parentElement.parentElement === document.body), true);
      await dialog.getByRole("button", { name: locale === "en" ? "Advanced setup" : "高级建群", exact: true }).click();
      const desktopBox = await dialog.boundingBox();
      const [left, right] = await dialog.locator(".createColumns > *").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
      assert.ok(Math.abs(left - right) <= 1, "both setup columns have equal room");
      assert.ok(desktopBox.width >= 760 && Math.abs(desktopBox.x + desktopBox.width / 2 - 590) <= 1,
        "the creation form is centered in the viewport and wider than the sidebar");
      await page.setViewportSize({ width: 420, height: 740 });
      const narrowBox = await dialog.boundingBox();
      assert.ok(await dialog.locator(".createColumns").evaluate(node => node.scrollWidth <= node.clientWidth &&
        node.lastElementChild.getBoundingClientRect().top >= node.firstElementChild.getBoundingClientRect().bottom));
      assert.ok(narrowBox.width > 360 && narrowBox.x >= 0 && narrowBox.x + narrowBox.width <= 420,
        "the creation form fits a narrow application window");
      assert.equal(await dialog.getByRole("alert").count(), 0, "list failures must not become creation errors");
      await dialog.getByRole("button", { name: locale === "en" ? "Create group" : "创建群聊", exact: true }).click();
      await dialog.getByRole("alert").filter({ hasText: "Creation fixture rejected" }).waitFor();
      state.mode = "ok";
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.clock.runFor(5000);
      assert.equal(await dialog.getByRole("alert").innerText(), "Creation fixture rejected", "successful polling does not clear creation errors");
      await dialog.getByRole("button", { name: locale === "en" ? "Cancel" : "取消", exact: true }).click();
      assert.equal(await alert.count(), 0, "creation errors stay inside their dialog");
      assert.deepEqual(state.errors, []);
    } finally { await page.close(); }
  });
}

test("group refresh cancels superseded requests and releases a timed-out retry", { timeout: 90000 }, async () => {
  const { page, state, section, alert, retry, refresh, expectPersistentFailure } = await fixture("en", "hold");
  const expectAbort = request => page.waitForEvent("requestfailed", { predicate: failed => failed === request, timeout: 10000 })
    .then(failed => assert.match(failed.failure()?.errorText ?? "", /ABORTED/, "the exact pending request must be cancelled"));
  try {
    await section.getByRole("status").waitFor();
    const timedOut = expectAbort(await state.nextHeld());
    await page.clock.runFor(15000);
    await timedOut;
    state.mode = "http";
    await expectPersistentFailure(true);
    assert.ok(state.logs.some(message => message.includes("GET /api/rooms")));
    state.mode = "ok"; await retry().click(); await alert.waitFor({ state: "detached" });
    await section.getByRole("button", { name: /Existing group/ }).first().waitFor();
    state.mode = "hold"; await refresh();
    const replaced = expectAbort(await state.nextHeld());
    state.mode = "ok"; state.name = "Newest group"; await refresh();
    await replaced;
    await section.getByRole("button", { name: /Newest group/ }).first().waitFor();
    for (const route of state.held.splice(0)) await route.fulfill({ json: { rooms: [{ id: "old", name: "Stale group", updatedAt: 0 }] } }).catch(() => {});
    await page.clock.runFor(1);
    assert.equal(await section.getByRole("button", { name: /Stale group/ }).count(), 0);
    state.mode = "hold"; await refresh();
    const unmounted = expectAbort(await state.nextHeld());
    await page.getByRole("button", { name: "Toggle fixture" }).click();
    await unmounted;
    const before = state.requests;
    await page.clock.runFor(20000);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    assert.equal(state.requests, before, "unmount removes polling and recovery listeners");
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("project workflow template keeps role controls when adding members", { timeout: 90000 }, async () => {
  const { page, state, section } = await fixture("zh-CN", "ok");
  try {
    await page.setViewportSize({ width: 1180, height: 850 });
    await section.getByRole("button", { name: /Existing group/ }).first().waitFor();
    await section.locator("button[aria-expanded]").first().hover();
    await section.getByRole("button", { name: "新建群聊", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "高级建群", exact: true }).click();
    const projectTemplate = dialog.getByRole("button", { name: /任务编排（高级）/ });
    await projectTemplate.click();
    assert.equal(await projectTemplate.getAttribute("aria-pressed"), "true");
    await dialog.getByRole("button", { name: "添加成员", exact: true }).click();
    assert.equal(await projectTemplate.getAttribute("aria-pressed"), "true", "adding a member must stay in project template");
    assert.equal(await dialog.getByLabel(/成员设定（可选）/).count(), 0, "project template must not switch to custom identity textareas");
    const roleSelect4 = dialog.getByLabel("职责 4", { exact: true });
    assert.equal(await roleSelect4.inputValue(), "worker");
    await roleSelect4.selectOption("planner");
    const create = dialog.getByRole("button", { name: "创建群聊", exact: true });
    const secondRole = dialog.getByLabel("职责 2", { exact: true });
    await secondRole.selectOption("coordinator");
    assert.equal(await dialog.getByLabel("职责 1", { exact: true }).inputValue(), "worker", "selecting a new lead demotes the previous lead");
    await secondRole.selectOption("worker");
    assert.equal(await create.isDisabled(), true, "a project roster needs a lead before submission");
    await dialog.getByText("请选择一位任务编排负责人", { exact: true }).waitFor();
    await secondRole.selectOption("coordinator");
    assert.equal(await dialog.getByText("高级选项", { exact: true }).count(), 0, "project mode has no reuse path that drops the template");
    if (process.env.PIORA_BROWSER_EVIDENCE_DIR) {
      await mkdir(process.env.PIORA_BROWSER_EVIDENCE_DIR, { recursive: true });
      await dialog.screenshot({ path: path.join(process.env.PIORA_BROWSER_EVIDENCE_DIR, "639-project-roster.png"), animations: "disabled" });
    }
    await create.click();
    await dialog.getByRole("alert").filter({ hasText: "Creation fixture rejected" }).waitFor();
    const payload = state.postBodies.at(-1);
    assert.equal(payload.template, "project");
    assert.equal(payload.agents.length, 4);
    assert.deepEqual(payload.agents.map((agent) => agent.role), ["worker", "coordinator", "reviewer", "planner"]);
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("room creation keeps the submitted retry identity separate from the editable draft across reloads", { timeout: 90000 }, async () => {
  const { page, state, section } = await fixture("en", "ok");
  const oldId = "legacy-project-creation-id";
  try {
    await page.setViewportSize({ width: 1180, height: 850 });
    await page.evaluate(clientCreationId => localStorage.setItem("piora-room-creation-draft", JSON.stringify({
      clientCreationId,
      name: "Old draft",
      description: "",
      cwd: "F:/fixture",
      template: "project",
      agents: [{ name: "阿策", role: "coordinator" }, { name: "小研", role: "worker" }, { name: "小审", role: "reviewer" }],
    })), oldId);
    const open = async () => {
      await section.getByRole("button", { name: /Existing group/ }).first().waitFor();
      await section.locator("button[aria-expanded]").first().hover();
      await section.getByRole("button", { name: "New group", exact: true }).click();
      await page.getByRole("button", { name: "Advanced setup", exact: true }).click();
    };
    const dialog = page.getByRole("dialog");
    const name = dialog.getByLabel("Teammate name 1", { exact: true });
    const lead = dialog.getByLabel("Role 2", { exact: true });
    const error = dialog.getByRole("alert").filter({ hasText: "Creation fixture rejected" });
    const create = dialog.getByRole("button", { name: "Create group", exact: true });
    await open();
    assert.equal(await name.inputValue(), "阿策");
    await create.click();
    await error.waitFor();
    assert.equal(state.postBodies.at(-1).clientCreationId, oldId);

    await name.fill("Updated teammate");
    await lead.selectOption("coordinator");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await open();
    assert.equal(await name.inputValue(), "Updated teammate");
    await page.reload();
    await open();
    assert.equal(await name.inputValue(), "Updated teammate");
    assert.equal(await lead.inputValue(), "coordinator");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("piora-room-creation-draft")).clientCreationId), oldId);

    await create.click();
    await error.waitFor();
    const editedSubmission = state.postBodies.at(-1);
    assert.notEqual(editedSubmission.clientCreationId, oldId);
    assert.deepEqual(editedSubmission.agents.map(member => member.role), ["worker", "coordinator", "reviewer"]);
    await dialog.getByRole("button", { name: "Retry creation", exact: true }).click();
    await error.waitFor();
    assert.deepEqual(state.postBodies.at(-1), editedSubmission);
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});

test("self-built identities support permanent deletion with confirmation focus-trap safety and independent env vars tab", { timeout: 90000 }, async () => {
  const { page, state } = await fixture("zh-CN", "ok");
  state.identities = [
    { id: "starter-1", starter: "engineer", name: "阿码", specialty: "写代码", tone: "ocean", revision: 1, createdAt: 1, updatedAt: 1 },
    { id: "custom-1", name: "自定义助手", specialty: "运维排障", tone: "mint", revision: 2, createdAt: 2, updatedAt: 2 },
    { id: "custom-archived", name: "已归档自建", specialty: "旧助手", tone: "amber", revision: 3, archived: true, createdAt: 3, updatedAt: 3 },
  ];
  try {
    await page.getByRole("button", { name: "智能体", exact: true }).click();
    const panel = page.getByRole("dialog").first();
    await page.getByRole("dialog", { name: "智能体" }).waitFor();

    // Built-in starter has NO permanent delete button in profile.
    await panel.getByRole("button", { name: "查看资料 阿码", exact: true }).click();
    await page.getByRole("dialog", { name: "阿码" }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "彻底删除", exact: true }).count(), 0);
    await panel.getByRole("button", { name: "返回", exact: true }).click();
    await page.getByRole("dialog", { name: "智能体" }).waitFor();

    // Open self-built agent profile -> test Environment Variables tab (#777).
    await panel.getByRole("button", { name: "查看资料 自定义助手", exact: true }).click();
    await page.getByRole("dialog", { name: "自定义助手" }).waitFor();
    await panel.getByRole("button", { name: "环境变量", exact: true }).click();
    await panel.getByRole("button", { name: "添加变量", exact: true }).click();
    await panel.getByLabel("变量名", { exact: true }).fill("MY_SECRET_TOKEN");
    await panel.getByLabel("变量值", { exact: true }).fill("tok-secret-value");
    await panel.getByLabel("密文", { exact: true }).check();
    await panel.getByRole("button", { name: "保存环境变量", exact: true }).click();
    await panel.getByText(/已保存。新会话自动生效/).waitFor();
    assert.equal(await panel.getByLabel("变量值", { exact: true }).inputValue(), "");
    await panel.getByRole("button", { name: "显示明文", exact: true }).click();
    await panel.getByRole("button", { name: "隐藏明文", exact: true }).waitFor();
    assert.equal(await panel.getByLabel("变量值", { exact: true }).inputValue(), "tok-secret-value");
    await panel.getByRole("button", { name: "立即应用 / 重启会话", exact: true }).click();
    await panel.getByText(/已重启 1 个空闲会话/).waitFor();

    // Switch back to Profile tab -> test permanent deletion (#779) & Escape focus-trap behavior.
    await panel.getByRole("button", { name: "资料", exact: true }).click();
    await panel.getByRole("button", { name: "彻底删除", exact: true }).click();
    const confirmDialog = page.getByRole("dialog", { name: "彻底删除智能体？" });
    await confirmDialog.waitFor();
    assert.match(await confirmDialog.textContent(), /关联私聊：2 个/);
    assert.match(await confirmDialog.textContent(), /关联群聊：1 个/);
    await page.keyboard.press("Escape");
    await confirmDialog.waitFor({ state: "detached" });
    assert.equal(await panel.isVisible(), true);

    await panel.getByRole("button", { name: "彻底删除", exact: true }).click();
    await confirmDialog.waitFor();
    await confirmDialog.getByRole("button", { name: "确认彻底删除", exact: true }).click();
    await confirmDialog.waitFor({ state: "detached" });
    await panel.getByText("自定义助手", { exact: true }).waitFor({ state: "detached" });

    // Open Archived list and permanently delete the archived self-built agent.
    await panel.getByRole("button", { name: /已归档 · 1/ }).click();
    await panel.getByRole("button", { name: "彻底删除 已归档自建", exact: true }).click();
    await confirmDialog.waitFor();
    await confirmDialog.getByRole("button", { name: "确认彻底删除", exact: true }).click();
    await confirmDialog.waitFor({ state: "detached" });
    await panel.getByText("已归档自建", { exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(state.errors, []);
  } finally { await page.close(); }
});
