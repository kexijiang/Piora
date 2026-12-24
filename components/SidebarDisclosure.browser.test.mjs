import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("sidebar preserves disclosure, separates project clicks and drags, and scrolls expanded chat lists", { timeout: 180000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-sidebar-disclosure-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), `module.exports=function(s){const prefix=require('node:path').basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`);
    await writeFile(path.join(directory, "entry.tsx"), `
import {useRef,useState} from 'react';import{createRoot}from'react-dom/client';
import{useResizablePanel}from'@/hooks/useResizablePanel';
import{I18nProvider}from'@/hooks/useI18n';
import{SidebarProjectArea}from'@/components/sidebar/SidebarProjectArea';
import{SidebarActivityArea}from'@/components/sidebar/activity-view/SidebarActivityArea';
import{AppTooltip}from'@/components/AppTooltip';
import{SidebarChatArea}from'@/components/sidebar/SidebarChatArea';
import{SidebarShell}from'@/components/sidebar/SidebarShell';
import{SidebarNavigation}from'@/components/sidebar/SidebarNavigation';
import{RoomSidebarSection}from'@/components/RoomSidebarSection';
import{useSidebarState}from'@/components/sidebar/useSidebarState';
import{buildSessionProjectGroups}from'@/lib/session-project-groups';
import{GitToolsPopover}from'@/components/workspace/GitToolsPopover';
const noop=()=>{}, asyncNoop=async()=>{}, empty=new Set();
const make=(id,day,cwd='C:/fixture',parentSessionId)=>({id,name:id,firstMessage:id,path:id+'.jsonl',cwd,projectRoot:cwd,modified:'2026-01-'+String(day).padStart(2,'0')+'T00:00:00Z',created:'2026-01-01T00:00:00Z',messageCount:1,parentSessionId});
const sessions=[make('pinned',1),make('fork',9,'C:/fixture','older'),make('newest',8),make('third',7),make('fourth',7),make('fifth',5),make('older',2),...Array.from({length:8},(_,i)=>make('older-'+i,1)),make('archived',10),make('small-a',2,'C:/small'),make('small-b',2,'C:/small'),...Array.from({length:5},(_,i)=>make('small-'+i,i<3?2:1,'C:/small'))];
const groups=location.search==='?checkouts'?buildSessionProjectGroups([
  {...make('main task',2,'C:/repo'),mainBranch:'main'},
  {...make('linked task',3,'C:/wt-test'),projectRoot:'C:/repo',worktreeBranch:'feature/topic'},
]):buildSessionProjectGroups(sessions,null,[{cwd:'C:/empty'}]);
const activities=Array.from({length:50},(_,i)=>({...make('item-'+String(i).padStart(2,'0'),i<4?8:7),name:'Activity title '+i+' '+ 'long '.repeat(20)}));
function PanelFixture({side}){
  const widthRef=useRef(260);
  const resize=useResizablePanel({
    ariaLabel:side, cssVariable:"--panel-width", defaultWidth:260, getMaxWidth:()=>window.innerWidth-600,
    getDefaultWidth:()=>window.innerWidth/3, growthDirection:side==="left"?"right":"left",
    minWidth:180, maxWidth:1200, widthRef, storageKey:"panel-"+side,
  });
  return <div id={side} ref={resize.panelRef} style={{width:"var(--panel-width)",height:40}}>
    <div {...resize.separatorProps}/>
  </div>;
}
function ActivityFixture(){
  const[selected,setSelected]=useState(null);
  const[catalog,setCatalog]=useState(activities);
  window.refreshActivity=()=>setCatalog([{...activities[0],modified:new Date().toISOString()},...activities.slice(1)]);
  return <I18nProvider><main style={{width:260,height:320,display:'flex',flexDirection:'column'}}>
    <AppTooltip/>
    <SidebarActivityArea active catalog={catalog} flags={{}} flagsReady catalogComplete snapshots={[]}
      running={new Set(['item-00'])} unread={empty} selectedId={selected} projectAliases={{'C:/fixture':'Fixture project'}}
      select={async session=>{setSelected(session.id);return true}} retryCatalog={noop} markRead={noop} openArchived={noop}/>
  </main></I18nProvider>
}
window.events={newChat:0,newProject:0,newSession:0,reorder:0,restored:0};window.roomRequests=0;window.roomName='Group';
window.fetch=async url=>{if(url.startsWith('/api/sessions?view=activity-preview')){const ids=new URL(url,location.href).searchParams.getAll('sessionId');return Response.json({items:ids.map(id=>({id,text:id==='item-02'?'':'Preview of '+id}))})}if(url==='/api/rooms'){window.roomRequests++;return new Response(JSON.stringify({rooms:[{id:'room',name:window.roomName,updatedAt:1,members:[],summary:{lastMessage:{seq:1,author:'Member',content:'Hello'}}}]}))}return new Response(JSON.stringify({sessions:[],runningSessionIds:[],tasks:[],models:[],modelList:[]}))};
function App(){const state=useSidebarState();const[selected,setSelected]=useState(null);const[chatCount,setChatCount]=useState(1);window.setChatCount=setChatCount;window.setOrder=state.setSessionOrder;window.selectFixtureSession=setSelected;const common={selectedSessionId:selected,runningSessionIds:new Set(['older']),unreadSessionIds:new Set(['fifth']),moveTargets:[],sessionFlags:{pinned:{pinned:true},archived:{archived:true}},sessionOrder:state.sessionOrder,onReorderSessions:(...args)=>{window.events.reorder++;(window.events.sessionReorders??=[]).push(args)}};
const togglePinnedProject=root=>state.setPinnedProjectRoots(prev=>{const next=new Set(prev);if(next.has(root))next.delete(root);else next.add(root);return next});
return <I18nProvider><main style={{width:320,height:'100vh'}}><SidebarShell>
{location.search.startsWith('?navigation')
  ? <SidebarNavigation activityView={false} onToggleActivity={noop} projectGroups={groups} onRequestNewSession={()=>window.events.newChat++}/>
  : <div className='conversation-toolbar-actions' id='git-toolbar'><GitToolsPopover cwd='C:/fixture' status={{isGitRepository:true,branch:'main',files:[],additions:0,deletions:0}} onOpenChanges={noop} onOpenCommit={noop} onSelectWorktree={noop}/></div>}
<div id='rooms' style={{display:'contents'}}><RoomSidebarSection sessions={[]} selectedSessionId={null} selectedRoomId={null} onSelectSession={location.search.startsWith('?navigation')?noop:undefined} initialRoomId='room' onSelectRoom={(_r,restore)=>{if(restore)window.events.restored++}}/></div>
<div id='projects' style={{display:'contents'}}><SidebarProjectArea {...common} loading={false} error={null} projectGroups={groups} selectedProject='C:/fixture' collapsedProjectKeys={state.collapsedProjectKeys} setCollapsedProjectKeys={state.setCollapsedProjectKeys} handleDefaultCwd={()=>{window.events.newProject++;return Promise.resolve()}} handleCustomPathClick={()=>window.events.newProject++} setSelectedCwd={noop} homeDir='' handleSelectSessionFromList={session=>setSelected(session.id)} handleNewSessionInProject={()=>window.events.newSession++} loadSessions={asyncNoop} handleSessionDeletedWithUndo={noop} patchSessionFlag={asyncNoop} duplicateSession={asyncNoop} markSessionUnread={noop} moveSession={asyncNoop} pinnedProjectRoots={state.pinnedProjectRoots} projectAliases={{}} mutedProjectRoots={empty} toggleProjectMuted={noop} togglePinnedProject={togglePinnedProject} renameProject={noop} removeProject={noop} onReorderProjects={(...args)=>{(window.events.projectReorders??=[]).push(args)}}/></div>
<div id='chats' style={{display:'contents'}}><SidebarChatArea {...common} sessions={Array.from({length:chatCount},(_,i)=>({...make(i?'Personal chat '+i:'Personal chat',1),projectless:true}))} onNewChat={()=>window.events.newChat++} onSelectSession={session=>setSelected(session.id)} onRenamed={noop} onSessionDeleted={noop} onFlagChange={noop} onDuplicate={noop} onMarkUnread={noop} onMoveSession={asyncNoop}/></div>
<footer id='account-fixture' style={{flex:'0 0 40px'}}/>
</SidebarShell></main></I18nProvider>}
createRoot(document.getElementById('root')).render(location.search==='?panels'?<main><PanelFixture side="left"/><PanelFixture side="right"/></main>:location.search==='?activity'?<ActivityFixture/>:<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    for (const locale of ["en", "zh-CN"]) {
      const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
      await page.clock.install();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(locale => {
        localStorage.setItem("pi-locale", locale);
        if (!localStorage.getItem("fixture-initialized")) {
          localStorage.setItem("fixture-initialized", "true");
          localStorage.setItem("piora:sidebar-collapsed-projects:v1", JSON.stringify(["C:/fixture", "C:/small", "C:/empty"]));
        }
      }, locale);
      await page.route("https://sidebar.test/**", async route => {
        const name = path.basename(new URL(route.request().url()).pathname);
        if (name.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, name)) });
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}body{margin:0}</style><div id="root"></div><script src="/bundle.js"></script>` });
      });
      if (locale === "en") {
        await page.goto("https://sidebar.test/?panels");
        const left = page.getByRole("separator", { name: "left" });
        await left.press("End");
        const expectWidths = async (leftWidth, rightWidth) => {
          await page.waitForFunction(([l, r]) => document.querySelector("#left").clientWidth === l
            && document.querySelector("#right").clientWidth === r, [leftWidth, rightWidth]);
          assert.equal(await left.getAttribute("aria-valuenow"), String(leftWidth));
          assert.equal(await page.evaluate(() => localStorage.getItem("panel-left")), "300");
        };
        await expectWidths(300, 300);
        await page.locator("main").evaluate(node => { node.style.display = "none"; });
        await page.setViewportSize({ width: 820, height: 1000 });
        await page.clock.runFor(400);
        await page.locator("main").evaluate(node => { node.style.display = ""; });
        await expectWidths(220, 220);
        await page.setViewportSize({ width: 1200, height: 1000 });
        await expectWidths(300, 400);
        await page.setViewportSize({ width: 900, height: 1000 });
      }
      await checkNavigationAlignment(page, locale);
      await page.goto("https://sidebar.test/?checkouts");
      const linked = page.locator('button[title="C:/wt-test"]');
      await linked.waitFor();
      assert.equal(await linked.textContent(), "wt-testfeature/topic");
      assert.equal(await page.locator('button[title="C:/repo"]').last().textContent(), "repomain");
      await page.locator('[data-session-drag-id="linked task"]').click();
      assert.equal(await linked.getAttribute("aria-current"), "true");
      await linked.click();
      await page.reload();
      assert.equal(await linked.getAttribute("aria-expanded"), "false");
      assert.equal(await page.locator('[data-session-drag-id="linked task"]').count(), 0);
      assert.equal(await page.locator('[data-session-drag-id="main task"]').count(), 1);
      await page.goto("https://sidebar.test/");
      const project = page.locator('[data-project-drag-root="C:/fixture"]');
      const previewIds = () => project.getByRole("treeitem").evaluateAll(rows => rows.map(row => row.dataset.sessionDragId));
      await page.waitForFunction(() => document.querySelector('[data-project-drag-root="C:/fixture"] button[aria-expanded]')?.getAttribute('aria-expanded') === 'false');
      const projectTitle = project.locator('button[title="C:/fixture"]');
      const projectRow = project.locator('[data-project-drag-handle]');
      for (const theme of ['light', 'dark', 'anime-sky']) {
        await page.evaluate(theme => {
          document.documentElement.classList.toggle('dark', theme === 'dark');
          document.documentElement.dataset.theme = theme;
        }, theme);
        for (const size of [14, 16, 18]) {
          await page.evaluate(size => document.documentElement.style.setProperty('--ui-font-size', `${size}px`), size);
          const headings = await page.locator('#rooms button[aria-expanded], .sidebar-projects-header button[aria-expanded], #chats button[aria-expanded]').evaluateAll(buttons => buttons.map(button => {
            const style = getComputedStyle(button);
            return { font: style.fontFamily, size: style.fontSize, weight: style.fontWeight, line: style.lineHeight, color: style.color };
          }));
          assert.equal(headings.length, 3);
          assert.deepEqual(headings[0], headings[1], 'groups and projects share the same heading typography');
          assert.deepEqual(headings[1], headings[2], 'projects and chats share the same heading typography');
          assert.equal(await page.locator('#rooms > section').evaluate(el => getComputedStyle(el).borderBottomWidth), '0px', 'groups do not draw a divider above projects');
          const centers = await page.locator('#git-toolbar > div > button').evaluate(el => [...el.children].map(child => {
            const box = child.getBoundingClientRect(); return box.y + box.height / 2;
          }));
          assert.ok(Math.max(...centers) - Math.min(...centers) <= 1, `${theme}/${size}px: Git icon, label and counts stay centered`);
        }
        await page.evaluate(() => document.documentElement.style.removeProperty('--ui-font-size'));
        for (const target of [projectTitle, projectRow.locator('button').first(), projectRow.locator('[data-project-drag-ignore] button').last()]) {
          await target.hover();
          await page.waitForTimeout(150);
          const fill = await projectRow.evaluate(el => {
            const style = getComputedStyle(el);
            return { background: style.backgroundColor, radius: parseFloat(style.borderTopLeftRadius) };
          });
          assert.notEqual(fill.background, 'rgba(0, 0, 0, 0)', `${theme}: hovering any part fills the whole project row`);
          assert.ok(fill.radius >= 8, `${theme}: the shared hover has rounded corners`);
          assert.deepEqual(await projectTitle.evaluate(el => ({ color: getComputedStyle(el).backgroundColor, image: getComputedStyle(el).backgroundImage })), { color: 'rgba(0, 0, 0, 0)', image: 'none' }, 'the title never paints a separate rectangular patch');
        }
        await page.mouse.move(700, 900);
        await projectTitle.focus();
        await page.waitForTimeout(150);
        assert.equal(await projectTitle.evaluate(el => el.matches(':focus-visible')), true);
        assert.notEqual(await projectRow.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'keyboard focus highlights the whole row');
        await projectTitle.evaluate(el => el.blur());
        await page.waitForTimeout(150);
        assert.equal(await projectRow.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'the fill clears after leaving the row');
      }
      await page.evaluate(() => { document.documentElement.classList.remove('dark'); delete document.documentElement.dataset.theme; });
      await projectTitle.hover();
      assert.equal(await projectTitle.evaluate(el => getComputedStyle(el).cursor), "grab");
      const projectAction = project.locator('[data-project-drag-ignore] button').last();
      await projectAction.hover();
      assert.equal(await projectAction.evaluate(el => getComputedStyle(el).cursor), "pointer", "functional buttons retain the click cursor");
      const sourceBox = await projectTitle.boundingBox();
      const destinationBox = await page.locator('[data-project-drag-root="C:/small"] [data-project-drag-handle]').boundingBox();
      await page.mouse.move(sourceBox.x + 30, sourceBox.y + sourceBox.height / 2);
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
      await page.mouse.down();
      assert.equal(await projectTitle.evaluate(el => getComputedStyle(el).cursor), "grab", "pointer down alone does not enter dragging state");
      await page.mouse.move(sourceBox.x + 36, sourceBox.y + sourceBox.height / 2 + 4);
      assert.equal(await projectTitle.evaluate(el => getComputedStyle(el).cursor), "grab", "sub-threshold pointer jitter does not trigger project dragging");
      await page.mouse.up();
      assert.equal(await project.locator('[data-project-drag-handle] button[aria-expanded]').first().getAttribute("aria-expanded"), "true", "sub-threshold click still toggles the project");
      await project.locator('[data-project-drag-handle] button[aria-expanded]').first().click();
      assert.equal(await project.locator('[data-project-drag-handle] button[aria-expanded]').first().getAttribute("aria-expanded"), "false");

      await page.mouse.move(sourceBox.x + 30, sourceBox.y + sourceBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(destinationBox.x + 40, destinationBox.y + destinationBox.height - 3);
      assert.equal(await projectTitle.evaluate(el => getComputedStyle(el).cursor), "grabbing", "moving beyond the threshold enters project dragging");
      await page.mouse.up();
      assert.deepEqual(await page.evaluate(() => window.events.projectReorders), [["C:/fixture", "C:/small", "after"]]);
      await page.clock.runFor(501); await page.clock.resume();
      assert.deepEqual(await previewIds(), [], "collapsed project hides all sessions");
      assert.equal(await page.locator('[data-project-drag-root="C:/small"]').getByRole("treeitem").count(), 0);
      assert.equal(await project.locator('[data-project-drag-handle] .sidebar-running-spinner').count(), 1, "hidden running sessions still surface on the project heading");
      const toggleProject = project.locator('[data-project-drag-handle] button[aria-expanded]').first();
      await toggleProject.click();
      assert.equal(await project.getByRole("treeitem").count(), 5, "projects initially show only five unarchived session rows");
      assert.equal(await project.getByRole("treeitem", { name: "archived", exact: true }).count(), 0);
      const moreName = count => locale === "en" ? `Show ${count} more` : `显示更多（${count} 个会话）`;
      const more = count => project.getByRole("button", { name: moreName(count), exact: true });
      await more(5).waitFor();
      const dates = project.locator('h3[data-activity-group="date"]');
      assert.equal(await project.locator('h3[data-activity-group="pinned"]').count(), 0);
      assert.equal(await dates.count(), 3, "one pin and four sessions on three dates");
      assert.equal(await project.locator("h3 button, h3[aria-expanded], h3 svg").count(), 0);
      assert.equal(await dates.first().evaluate(el => getComputedStyle(el, "::after").borderTopWidth), "1px");
      assert.deepEqual(await previewIds(), ["pinned", "older", "newest", "third", "fourth"]);
      await dates.nth(1).click();
      assert.deepEqual(await previewIds(), ["pinned", "older", "newest", "third", "fourth"], "a date is a static separator");
      await page.evaluate(() => {
        const days = [...document.querySelectorAll('[data-project-drag-root="C:/fixture"] [data-session-day]')].map(row => row.dataset.sessionDay);
        localStorage.setItem("piora:collapsed-session-days:v1:project:C:/fixture", JSON.stringify(["heading:pinned", ...days]));
      });
      await toggleProject.click();
      await toggleProject.click();
      assert.deepEqual(await previewIds(), ["pinned", "older", "newest", "third", "fourth"], "stale fold preferences cannot hide rows");
      await page.evaluate(() => window.selectFixtureSession("newest"));
      await project.locator('[data-session-drag-id="newest"][aria-selected="true"]').waitFor();
      await toggleProject.click();
      await page.evaluate(() => window.selectFixtureSession("third"));
      await toggleProject.click();
      await project.locator('[data-session-drag-id="third"][aria-selected="true"]').waitFor();
      assert.equal(await dates.count(), 3, "external navigation while closed preserves visible days");
      await project.locator('[data-session-drag-id="newest"]').press("ArrowDown");
      await page.waitForFunction(() => document.activeElement?.dataset.sessionDragId === "third");
      await project.locator('[data-session-drag-id="fourth"]').scrollIntoViewIfNeeded();
      await mkdir(path.join(repo, ".verification/sidebar-disclosure"), { recursive: true });
      await page.screenshot({ path: path.join(repo, `.verification/sidebar-disclosure/${locale}-five-sessions.png`) });

      const fourth = project.getByRole("treeitem", { name: "fourth", exact: true });
      const fourthBox = await fourth.boundingBox();
      await page.mouse.move(fourthBox.x + 80, fourthBox.y + fourthBox.height / 2);
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
      await page.mouse.down();
      assert.equal(await page.evaluate(() => document.body.style.cursor), "grabbing", "session dragging also begins immediately");
      await page.mouse.up();
      assert.equal(await fourth.getAttribute("aria-selected"), "true", "press and release without movement still selects the session");
      assert.equal(await page.evaluate(() => window.events.reorder), 0);
      assert.equal(await page.evaluate(() => document.body.style.cursor), "");

      const thirdBox = await project.getByRole("treeitem", { name: "third", exact: true }).boundingBox();
      await page.mouse.down();
      assert.equal(await page.evaluate(() => document.body.style.cursor), "grabbing");
      await page.mouse.move(thirdBox.x + 80, thirdBox.y + 3);
      await page.mouse.up();
      assert.deepEqual(await page.evaluate(() => window.events.sessionReorders), [["fourth", "third", "before"]]);
      assert.equal(await fourth.getAttribute("aria-selected"), "true", "reordering does not open another conversation");
      const otherDay = await project.locator('[data-session-drag-id="newest"]').boundingBox();
      await page.mouse.move(fourthBox.x + 80, fourthBox.y + fourthBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(otherDay.x + 80, otherDay.y + 5);
      assert.equal(await project.getByRole("status").textContent(), locale === "en" ? "Drag within the same group" : "只能在同一分组内排序");
      await page.mouse.up();
      assert.deepEqual(await page.evaluate(() => window.events.sessionReorders), [["fourth", "third", "before"]], "cross-date drops are ignored");
      const pinBox = await project.locator('[data-session-drag-id="pinned"]').boundingBox();
      const separator = await dates.first().boundingBox();
      await page.mouse.move(fourthBox.x + 80, fourthBox.y + fourthBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(pinBox.x + 80, pinBox.y + pinBox.height / 2);
      assert.equal(await project.getByRole("status").textContent(), locale === "en" ? "Drag within the same group" : "只能在同一分组内排序");
      await page.mouse.up();
      await page.mouse.move(fourthBox.x + 80, fourthBox.y + fourthBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(thirdBox.x + 80, thirdBox.y + 3);
      await page.mouse.move(separator.x + 80, separator.y + separator.height / 2);
      await page.mouse.up();
      assert.deepEqual(await page.evaluate(() => window.events.sessionReorders), [["fourth", "third", "before"]], "pins and separators reject date-row drops");
      await page.clock.runFor(501); await page.clock.resume();

      const small = page.locator('[data-project-drag-root="C:/small"]');
      const smallToggle = small.locator('[data-project-drag-handle] button[aria-expanded]').first();
      await smallToggle.click();
      assert.equal(await small.getByRole("treeitem").count(), 5);
      await more(5).focus(); await page.keyboard.press("Enter");
      assert.equal(await project.getByRole("treeitem").count(), 10, "show more adds exactly five rows");
      assert.equal(await small.getByRole("treeitem").count(), 5, "each project's page is independent");
      await small.getByRole("button", { name: moreName(2), exact: true }).click();
      assert.equal(await small.getByRole("treeitem").count(), 7);
      assert.equal(await small.getByRole("button", { name: /Show \d+ more|显示更多/ }).count(), 0);
      const smallDates = small.locator('h3[data-activity-group="date"]');
      assert.equal(await smallDates.count(), 2);
      await smallDates.last().click();
      assert.equal(await small.getByRole("treeitem").count(), 7);
      await small.getByRole("button", { name: locale === "en" ? "Show fewer" : "收起会话" }).click();
      assert.equal(await small.getByRole("treeitem").count(), 5);
      assert.equal(await smallDates.count(), 1);
      await smallToggle.click();
      await smallToggle.click();
      assert.equal(await smallDates.count(), 1, "a full page does not show an empty date heading");
      await small.getByRole("button", { name: moreName(2), exact: true }).click();
      assert.equal(await smallDates.count(), 2);
      assert.equal(await small.getByRole("treeitem").count(), 7, "show more reveals the next date and its sessions");
      assert.equal(await project.getByRole("treeitem").count(), 10);
      await smallToggle.click();
      const parent = project.getByRole("treeitem", { name: "older", exact: true });
      if (await parent.getAttribute("aria-expanded") === "false") await parent.press("ArrowRight");
      await page.waitForFunction(() => document.querySelector('[data-session-drag-id="fork"]')?.getAttribute('aria-level') === '2');
      const sessionDay = id => project.locator(`[data-session-drag-id="${id}"]`).evaluate(row => row.closest("[data-session-day]").dataset.sessionDay);
      assert.equal(await sessionDay("fork"), await sessionDay("older"), "a fork stays under the root even on another day");
      const forkChevron = project.locator('[data-session-drag-id="older"] button[aria-expanded] svg');
      assert.ok((await forkChevron.boundingBox()).width >= 13);
      assert.equal(await project.getByRole("treeitem").count(), 10, "expanded fork rows also count toward the page limit");
      await more(5).click();
      assert.equal(await project.getByRole("treeitem").count(), 15, "a second click adds the next five rows");
      assert.equal(await project.getByRole("button", { name: /Show \d+ more|显示更多/ }).count(), 0, "the button disappears after the final page");
      await toggleProject.click();
      await page.evaluate(() => window.selectFixtureSession(null));
      await toggleProject.click();
      assert.equal(await project.getByRole("treeitem").count(), 5, "reopening a project restores its compact default");
      await page.evaluate(() => window.selectFixtureSession("older-7"));
      await project.getByRole("treeitem", { name: "older-7", exact: true }).waitFor();
      assert.equal(await project.getByRole("treeitem", { name: "older-7", exact: true }).getAttribute("aria-selected"), "true", "external selections reveal their batch instead of disappearing behind show more");
      await project.getByRole("treeitem", { name: "fork", exact: true }).click();
      assert.equal(await project.getByRole("treeitem", { name: "fork", exact: true }).getAttribute("aria-selected"), "true");
      await toggleProject.click();
      assert.deepEqual(await previewIds(), [], "clicking the project again fully collapses it");
      await page.evaluate(() => window.setOrder(["fourth", "fork"]));

      const chats = page.locator("#chats");
      const chatToggle = chats.locator('button[aria-expanded]').first();
      const roomToggle = page.locator('#rooms button[aria-expanded]').first();
      const projectsToggle = page.locator('.sidebar-projects-header button[aria-expanded]');
      const clickBlank = async toggle => {
        const box = await toggle.boundingBox();
        assert.ok(box.width > 220, "the toggle includes the blank part of the heading");
        assert.equal(await toggle.evaluate(element => getComputedStyle(element).cursor), "pointer");
        await toggle.click({ position: { x: box.width - 4, y: box.height / 2 } });
      };
      await clickBlank(chatToggle);
      assert.equal(await chatToggle.getAttribute("aria-expanded"), "false");
      assert.equal(await chats.getByRole("treeitem").count(), 0);
      await chats.getByRole("button", { name: locale === "en" ? "New projectless chat" : "新建无项目聊天", exact: true }).click();
      assert.equal(await page.evaluate(() => window.events.newChat), 1);
      assert.equal(await chatToggle.getAttribute("aria-expanded"), "false");
      await chatToggle.focus(); await page.keyboard.press("Enter");
      assert.equal(await chats.getByRole("treeitem").count(), 1);
      assert.equal(await chats.locator("[data-activity-group]").count(), 0, "personal chats remain ungrouped");
      await page.keyboard.press("Space");
      assert.equal(await chatToggle.getAttribute("aria-expanded"), "false");

      await clickBlank(roomToggle);
      assert.equal(await roomToggle.getAttribute("aria-expanded"), "false");
      await page.waitForFunction(() => window.events.restored === 1);
      const previousRequests = await page.evaluate(() => { window.roomName = "Updated group"; return window.roomRequests; });
      await page.waitForFunction(count => window.roomRequests > count, previousRequests, { timeout: 8000 });
      const roomCreate = page.locator('#rooms').getByRole("button", { name: /^(New group|新建群聊)$/ });
      const roomSection = page.locator('#rooms > section');
      const headerHeight = await roomToggle.locator("..").evaluate(element => element.getBoundingClientRect().height);
      assert.equal(await roomSection.evaluate(element => element.getBoundingClientRect().height), headerHeight, "a collapsed group section adds no blank space below its heading");
      await roomToggle.hover();
      assert.ok(await roomCreate.evaluate(element => getComputedStyle(element.parentElement).pointerEvents === "auto"));
      await roomCreate.click();
      await page.getByRole("dialog").waitFor();
      assert.equal(await roomToggle.getAttribute("aria-expanded"), "false");
      await page.keyboard.press("Escape");
      await roomToggle.focus(); await page.keyboard.press("Enter");
      await page.getByRole("button", { name: /Updated group/ }).first().waitFor();
      await page.keyboard.press("Space");
      assert.equal(await roomToggle.getAttribute("aria-expanded"), "false");

      await toggleProject.click();
      await project.getByRole("treeitem", { name: "fork", exact: true }).waitFor();
      const folderStates = () => page.locator('[data-project-drag-handle] button[aria-expanded]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-expanded')));
      const beforeCollapse = await folderStates();
      const originalProject = await project.elementHandle();
      const originalRows = await previewIds();
      assert.ok(originalProject && originalRows.length > 0);
      assert.ok(beforeCollapse.includes('true') && beforeCollapse.includes('false'), 'start with a mix of expanded and collapsed folders');
      await clickBlank(projectsToggle);
      assert.equal(await projectsToggle.getAttribute("aria-expanded"), "false");
      assert.equal(await page.locator('[data-project-drag-root]:visible').count(), 0, 'the entire project list is hidden');
      assert.deepEqual(await folderStates(), beforeCollapse, 'collapsing the list never changes individual folders');
      assert.ok(await page.locator('#projects > section').evaluate(section => section.getBoundingClientRect().height <= section.querySelector('.sidebar-projects-header').getBoundingClientRect().height + 1), 'collapsed section does not reserve blank space');
      await page.locator('.sidebar-projects-header').getByRole("button", { name: locale === "en" ? "New project" : "新建项目", exact: true }).click();
      assert.equal(await page.evaluate(() => window.events.newProject), 1);
      assert.equal(await projectsToggle.getAttribute("aria-expanded"), "false");
      await projectsToggle.focus(); await page.keyboard.press("Space");
      assert.equal(await projectsToggle.getAttribute("aria-expanded"), "true");
      assert.deepEqual(await folderStates(), beforeCollapse, 'expanding restores the original folder states');
      assert.equal(await project.evaluate((node, previous) => node === previous, originalProject), true, "toggling the project section preserves its mounted subtree");
      assert.deepEqual(await previewIds(), originalRows, "the same ordered conversation rows return when the section opens");
      await originalProject.dispose();
      assert.ok(await project.getByRole("treeitem").count() > 0);
      await projectsToggle.click();
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#chats button[aria-expanded]')?.getAttribute('aria-expanded') === 'false');
      assert.equal(await roomToggle.getAttribute("aria-expanded"), "false");
      assert.equal(await projectsToggle.getAttribute("aria-expanded"), "false");
      assert.deepEqual(await previewIds(), [], "collapsed state persists after reload");
      assert.equal(await page.locator('[data-project-drag-root]:visible').count(), 0);
      await projectsToggle.focus(); await page.keyboard.press('Enter');
      assert.deepEqual(await folderStates(), beforeCollapse, 'individual folder states also survive reload');
      await page.waitForFunction(() => window.events.restored === 1);
      if (locale === "en") {
        await projectsToggle.click();
        await page.evaluate(() => window.setChatCount(40));
        await chatToggle.click();
        const chatList = chats.locator('[data-session-drag-scroll]');
        assert.equal(await chats.getByRole("treeitem").count(), 5);
        await chats.getByRole("button", { name: moreName(5) }).click();
        assert.equal(await chats.getByRole("treeitem").count(), 10);
        const chatBounds = await chatList.boundingBox();
        const account = page.locator('#account-fixture');
        const accountBounds = await account.boundingBox();
        assert.ok(chatBounds.height > 240 && Math.abs(chatBounds.y + chatBounds.height - accountBounds.y) <= 1,
          "the chat-only list fills the space above the account area");

        await projectsToggle.click();
        await more(5).click();
        await page.setViewportSize({ width: 900, height: 560 });
        const projectScroll = page.locator('.sidebar-project-scroll');
        await page.evaluate(() => window.setChatCount(2));
        await chats.getByRole("treeitem").nth(2).waitFor({ state: "detached" });
        assert.equal(await chats.getByRole("treeitem").count(), 2);
        assert.ok(await chatList.evaluate(element => element.scrollHeight <= element.clientHeight + 1),
          "two personal chats fit without an inner scrollbar even with many projects");
        await page.evaluate(() => window.setChatCount(40));
        await chats.getByRole("treeitem").nth(4).waitFor();
        await chatToggle.click();
        await projectScroll.evaluate(node => node.scrollTop = 0);
        await chatToggle.click();
        await chatList.waitFor();
        assert.equal(await projectScroll.evaluate(node => node.scrollTop), 0, "opening chats preserves the top project");
        const scrolls = locator => locator.evaluate(element => element.clientHeight > 0 && element.scrollHeight > element.clientHeight);
        assert.equal(await scrolls(projectScroll), true, "projects scroll in the short sidebar");
        assert.equal(await scrolls(chatList), true, "chats also scroll in the short sidebar");
        assert.ok(await account.evaluate(element => element.getBoundingClientRect().bottom <= window.innerHeight),
          "both expanded sections stay within the short sidebar");
        await projectScroll.hover();
        await page.mouse.wheel(0, 150);
        await page.waitForFunction(() => document.querySelector('.sidebar-project-scroll').scrollTop > 0);
        assert.equal(await chatList.evaluate(element => element.scrollTop), 0, "project scrolling leaves chats in place");
        await chatList.hover();
        await page.mouse.wheel(0, 150);
        await page.waitForFunction(() => document.querySelector('#chats [data-session-drag-scroll]').scrollTop > 0);
      }
      assert.deepEqual(errors, []);
      await mkdir(path.join(repo, ".verification/sidebar-disclosure"), { recursive: true });
      await page.screenshot({ path: path.join(repo, `.verification/sidebar-disclosure/${locale}.png`) });
      await page.clock.setFixedTime(new Date("2026-01-09T12:00:00Z"));
      await page.goto("https://sidebar.test/?activity");
      await checkCompactActivity(page, locale);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});

async function checkNavigationAlignment(page, locale) {
  const measure = button => button.evaluate(el => {
    const box = el.getBoundingClientRect();
    const icon = el.querySelector("svg").getBoundingClientRect();
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    range.selectNodeContents(text.nextNode());
    const label = range.getBoundingClientRect();
    return { left: box.left, right: box.right, height: box.height, icon: icon.left + icon.width / 2,
      text: label.left, labelBottom: label.bottom - box.top };
  });
  for (const pinned of [false, true]) {
    await page.goto("https://sidebar.test/?navigation");
    const projectRows = page.locator(".sidebar-project-scroll [data-project-drag-root]");
    const target = page.locator('[data-project-drag-root="C:/small"]');
    const title = target.locator('button[title="C:/small"]');
    await title.waitFor();
    const original = await projectRows.evaluateAll(rows => rows.map(row => row.dataset.projectDragRoot));
    assert.notEqual(original[0], "C:/small");
    if (pinned) {
      await title.hover();
      await target.getByRole("button", { name: locale === "en" ? "Project menu for small" : "small 的项目菜单" }).click();
      await page.getByRole("menuitem", { name: locale === "en" ? "Pin" : "置顶", exact: true }).click();
      assert.equal(await projectRows.first().getAttribute("data-project-drag-root"), "C:/small");
      assert.equal(await page.locator('button[title="C:/small"]').count(), 1, "pinning keeps one interactive project below rooms");
      assert.ok(await page.locator("#rooms").evaluate(rooms => Boolean(rooms.compareDocumentPosition(document.querySelector('[data-project-drag-root="C:/small"]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
      await title.click();
      await target.getByRole("treeitem").first().waitFor();
      assert.equal(await title.getAttribute("aria-expanded"), "true");
      await title.click();
      assert.equal(await title.getAttribute("aria-expanded"), "false");
    }
    const chat = page.getByRole("button", { name: locale === "en" ? "New chat" : "新对话", exact: true });
    const agents = page.getByRole("button", { name: locale === "en" ? "Agents" : "智能体", exact: true });
    for (const width of [208, 320]) {
      await page.locator("main").evaluate((el, w) => { el.style.width = w + "px"; }, width);
      const [a, b] = await Promise.all([measure(chat), measure(agents)]);
      assert.ok(a.left > 0 && a.right < width && a.icon < a.text && a.text < a.right);
      assert.deepEqual(b, a, `sidebar action alignment (${locale}, ${width}px, pinned=${pinned})`);
    }
    if (pinned) {
      await target.getByRole("button", { name: locale === "en" ? "Unpin project" : "取消置顶", exact: true }).click();
      assert.deepEqual(await projectRows.evaluateAll(rows => rows.map(row => row.dataset.projectDragRoot)), original);
    }
    await chat.press("Enter");
    assert.equal(await page.evaluate(() => window.events.newChat), 1);
  }
}

async function checkCompactActivity(page, locale) {
  const row = i => page.locator(`[data-activity-session="item-${String(i).padStart(2, "0")}"]`);
  await page.mouse.move(600, 400);
  const tooltip = page.getByRole("tooltip");
  const preview = text => tooltip.filter({ hasText: text });
  await page.locator('[data-activity-session="item-00"][title*="Preview of item-00"]').waitFor();
  assert.equal(await preview("Preview of item-00").count(), 0);
  assert.ok(await row(0).locator("time").isVisible());
  assert.equal(await row(0).getByText("Fixture project").isVisible(), true);
  assert.equal(await row(0).evaluate(el => el.scrollWidth <= el.clientWidth), true);
  const height = async i => (await row(i).boundingBox()).height;
  const nextY = (await row(1).boundingBox()).y;
  const assertStable = async () => {
    assert.equal(await height(0), 48);
    assert.equal((await row(1).boundingBox()).y, nextY, "preview never moves adjacent rows");
  };
  assert.equal(await height(0), 48);
  await row(0).hover();
  await preview("Preview of item-00").waitFor();
  await assertStable();
  await row(0).click();
  await page.mouse.move(600, 400);
  assert.equal(await row(0).getAttribute("aria-current"), "true");
  assert.ok(await preview("Preview of item-00").isVisible());
  await assertStable();
  const marker = await row(0).locator('[aria-hidden="true"]').first().boundingBox();
  assert.equal(marker.height, 16);
  assert.equal(marker.y + 8, (await row(0).boundingBox()).y + 24);
  // A session arrives between the sidebar clock's 30-second ticks.
  await page.clock.setFixedTime(new Date("2026-01-09T12:00:14Z"));
  await page.evaluate(() => {
    const serve = window.fetch;
    window.fetch = async (url, ...args) => {
      if (url.includes("view=activity-preview") && url.includes("item-00")) {
        await new Promise(resolve => { window.finishRefresh = resolve; });
        window.fetch = serve;
        return Response.json({ items: [{ id: "item-00", text: "Updated preview" }] });
      }
      return serve(url, ...args);
    };
    window.refreshActivity();
  });
  await page.waitForFunction(() => typeof window.finishRefresh === "function");
  assert.equal(await preview("Preview of item-00").count(), 0, "a pending preview refresh cannot display the previous revision");
  const time = row(0).locator("time");
  assert.equal(await time.getAttribute("datetime"), "2026-01-09T12:00:14.000Z");
  assert.equal(await time.textContent(), locale === "en" ? "· Just now" : "· 刚刚");
  await assertStable();
  await page.clock.setFixedTime(new Date("2026-01-09T12:00:15Z"));
  await page.evaluate(() => window.finishRefresh());
  await preview("Updated preview").waitFor();
  assert.equal(await time.textContent(), "· " + new Intl.RelativeTimeFormat(locale).format(-1, "second"));
  await assertStable();
  await row(2).hover();
  await preview("Activity title 2 ").waitFor();
  assert.equal(await tooltip.textContent(), await row(2).getByText(/^Activity title 2 /).textContent());
  assert.equal(await height(2), 48, "no blank preview space");
  await page.mouse.move(600, 400);
  await row(0).focus();
  let current = 0;
  for (const i of [...Array.from({ length: 16 }, (_, i) => i + 1), 15, 14]) {
    await page.keyboard.press(i < current ? "ArrowUp" : "ArrowDown");
    current = i;
    await page.waitForFunction(id => document.activeElement?.dataset.activitySession === id, "item-" + String(i).padStart(2, "0"));
    assert.equal(await height(i), 48, "keyboard focus keeps the compact height");
    if (i === 1) await assertStable();
  }
  await preview("Preview of item-14").waitFor();
  await page.waitForFunction(() => {
    const row = document.activeElement;
    const rect = row.getBoundingClientRect();
    const viewport = row.closest("[data-virtual-list]").parentElement.getBoundingClientRect();
    return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
  });
  await page.screenshot({ path: path.join(repo, `.verification/sidebar-disclosure/${locale}-activity.png`) });
}
