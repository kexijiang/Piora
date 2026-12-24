import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const source = ts.createSourceFile("AppShell.tsx", await readFile(path.join(repo, "components/AppShell.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const callbacks = new Map(), helpers = new Map();
function collect(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
    const callback = node.initializer.arguments[0];
    if (callback && ts.isArrowFunction(callback)) callbacks.set(node.name.text, callback.getText(source));
  }
  if (ts.isFunctionDeclaration(node) && node.name) helpers.set(node.name.text, node.getText(source));
  ts.forEachChild(node, collect);
}
collect(source);
const sessions = [
  { id: "a", cwd: "F:\\Alpha", projectRoot: "F:\\Alpha", name: "Alpha existing chat" },
  { id: "a2", cwd: "F:\\Alpha", projectRoot: "F:\\Alpha", name: "Alpha second chat" },
  { id: "b", cwd: "F:\\Beta", projectRoot: "F:\\Beta", name: "Beta existing chat" },
  { id: "c", cwd: "F:\\Notes", projectRoot: "F:\\Notes", name: "Non-Git chat" },
  { id: "aw", cwd: "F:\\Alpha-worktrees\\feature", projectRoot: "F:\\Alpha", name: "Alpha worktree chat" },
  { id: "p", cwd: "C:\\Users\\user\\pi-cwd-chat", projectless: true, name: "Projectless existing chat" },
].map(item => ({ ...item, path: `${item.cwd}\\${item.id}.jsonl`, created: "2026-10-20T00:00:00Z", modified: "2026-10-20T01:00:00Z", messageCount: 2, firstMessage: item.name }));

test("one project-session click keeps the chosen chat through cwd effects and delayed confirmations", { timeout: 120000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-sidebar-selection-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("piora-sidebar-selection-"));
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(directory, "css.cjs"), `const path=require('node:path');module.exports=function(s){const prefix=path.basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(m,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)};`);
  await writeFile(path.join(directory, "stub.tsx"), "export const DirectoryPicker=()=>null;export const RoomSidebarSection=()=>null;export const ConversationSearchDialog=()=>null;");
  await writeFile(path.join(directory, "entry.tsx"), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {GitToolsPopover} from "@/components/workspace/GitToolsPopover";
import {SessionSidebar} from '@/components/SessionSidebar'; import {I18nProvider} from '@/hooks/useI18n';
import {useRoomSelection} from '@/hooks/useRoomSelection';
import {useBrowserPanelNavigation} from '@/hooks/useBrowserPanelNavigation';
import {parseWorkspaceContinuity,workspaceContinuityStorageKey} from '@/lib/workspace-continuity';
import {isProjectlessChatCwd} from '@/lib/projectless-chat-path';
${["getSelectionHistoryState", "replaceUrlWithoutNextNavigation"].map(name => helpers.get(name)).join("\n")}
const sessions=${JSON.stringify(sessions)};
window.states=[]; window.confirmations=[];
function App(){
  const [selectedSession,setSelectedSession]=React.useState(sessions[0]);
  const { selectedRoom, setSelectedRoom, updateSelectedRoom, clearDeletedRoom } = useRoomSelection();
  const [refreshKey,setRefreshKey]=React.useState(0);
  const [newSessionCwd,setNewSessionCwd]=React.useState(null);
  const [sessionKey,setSessionKey]=React.useState(0);
  const [activeCwd,setActiveCwd]=React.useState(sessions[0].cwd);
  const [activeProjectRoot,setActiveProjectRoot]=React.useState(sessions[0].projectRoot);
  const activeProjectRootRef=React.useRef(sessions[0].projectRoot);
  const selectedSessionIdRef=React.useRef(null); selectedSessionIdRef.current=selectedSession?.id??null;
  const suppressCwdBumpRef=React.useRef(false),chatInputRef=React.useRef({focus(){}});
  const workspaceNavigationVersionRef=React.useRef(0);
  const [fileTabs,setFileTabs]=React.useState([]),[activeFileTabId,setActiveFileTabId]=React.useState(null);
  const [rightPanelOpen,setRightPanelOpen]=React.useState(false),[rightPanelTab,setRightPanelTab]=React.useState('files'),isMobile=false;
  useBrowserPanelNavigation(selectedSession?.id??'new:'+sessionKey,rightPanelTab,setRightPanelOpen);
  window.panel=()=>({open:rightPanelOpen,tab:rightPanelTab});
  window.preparePanel=tab=>{setRightPanelTab(tab);setRightPanelOpen(true)};
  const [,setSettingsDialogOpen]=React.useState(false),[,setHistoryDialogOpen]=React.useState(false),[,setHistoryLocation]=React.useState(null);
  const [,setActiveTopPanel]=React.useState(null),[,setNewSessionInitialModel]=React.useState(null),[,setNewSessionInitialPrompt]=React.useState(null);
  const [,setFocusedEntryId]=React.useState(null),[,setSystemPrompt]=React.useState(null),[,setInitialSessionRestored]=React.useState(true),[,setSidebarOpen]=React.useState(true);
  const [launcherRequest,setLauncherRequest]=React.useState(null),[,setOnboardingProjectCwd]=React.useState(null),[,setOnboardingProjectPickerRequestKey]=React.useState(0);
  const [,setInitialCwdError]=React.useState(null),[,setInitialCwdStatus]=React.useState('idle');
  const translate=React.useCallback(key=>key,[]);
  const requestConfirmation=()=>new Promise(resolve=>{window.confirmations.push(resolve)});
  const handleCwdChange=React.useCallback(${callbacks.get("handleCwdChange")},[activeFileTabId,fileTabs,rightPanelTab,selectedRoom,selectedSession,translate]);
  const handleSelectSession=React.useCallback(${callbacks.get("handleSelectSession")},[isMobile,selectedSession]);
  const handleNewSession=React.useCallback(${callbacks.get("handleNewSession")},[isMobile]);
  const handleRequestNewSession=React.useCallback(${callbacks.get("handleRequestNewSession")},[isMobile]);
  const handleNewSessionLaunch=React.useCallback(${callbacks.get("handleNewSessionLaunch")},[activeCwd,fileTabs,handleNewSession]);
  const handleSelectRoom=React.useCallback(${callbacks.get("handleSelectRoom")},[setSelectedRoom,isMobile]);
  const handleRoomDeleted=React.useCallback(${callbacks.get("handleRoomDeleted")},[clearDeletedRoom]);
  window.rooms={select:handleSelectRoom,deleted:handleRoomDeleted,update:updateSelectedRoom,
    read:()=>({id:selectedRoom?.id??null,name:selectedRoom?.name??null,refreshKey,sessionKey})};
  window.navigation=()=>({id:selectedSession?.id??null,cwd:activeCwd,project:activeProjectRoot,sessionKey,newSessionCwd,launcherRequest,tabs:fileTabs.map(tab=>tab.id)});
  window.submitNewProjectChat=()=>handleNewSessionLaunch({cwd:launcherRequest.project.cwd,projectRoot:launcherRequest.project.root,prompt:{id:'fixture-launch',message:'Hello'}});
  window.startCwdChange=(cwd)=>{window.pendingCwdChange=handleCwdChange(cwd,cwd)};
  window.makeDirty=()=>setFileTabs([{id:'dirty',filePath:'F:\\\\Alpha\\\\edited.ts',isDirty:true}]);
  window.makeClean=()=>setFileTabs([]);
  React.useLayoutEffect(()=>{window.states.push(window.navigation())},[selectedSession,sessionKey,newSessionCwd]);
  const checkout=selectedSession?.cwd??newSessionCwd??activeCwd;
  const gitStatus={isGitRepository:true,repositoryRoot:checkout,files:[],additions:3,deletions:1,branch:checkout?.includes('layout-check')?'layout-check':checkout?.includes('feature')?'feature':'main'};
  return <I18nProvider><aside style={{width:320,height:800}}><SessionSidebar selectedSessionId={selectedSession?.id??null}
    selectedCwd={selectedSession?.projectless?null:selectedSession?.cwd??newSessionCwd??null} activeProjectRoot={activeProjectRoot} onSelectSession={handleSelectSession}
    onNewSession={handleNewSession} onRequestNewSession={handleRequestNewSession} onCwdChange={handleCwdChange} /></aside>
    <main>{checkout&&!checkout.includes('Notes')&&!selectedSession?.projectless&&<GitToolsPopover key={checkout} cwd={checkout} status={gitStatus} onOpenChanges={()=>{window.openedChanges=true}} onOpenCommit={()=>{window.openedCommit=true}} onSelectWorktree={path=>handleNewSession('worktree-fixture',path)}/>}<output>{selectedSession?selectedSession.name:'New session'}</output><textarea key={sessionKey} aria-label="composer" defaultValue={selectedSession?.id??'new'}/></main></I18nProvider>
}
createRoot(document.getElementById('root')).render(<App/>);`);
  const compiler = webpack({ mode: "development", target: "web", devtool: false,
    entry: path.join(directory, "entry.tsx"), output: { path: directory, filename: "bundle.js", publicPath: "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } },
    plugins: [new webpack.NormalModuleReplacementPlugin(/[/\\](DirectoryPicker|RoomSidebarSection|ConversationSearchDialog)$/, path.join(directory, "stub.tsx"))],
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
  });
  await new Promise((resolve,reject)=>compiler.run((error,stats)=>compiler.close(()=>error||stats.hasErrors()?reject(error||new Error(stats.toString({all:false,errors:true}))):resolve())));
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 1100, height: 850 } });
  const errors=[]; page.on("pageerror",error=>errors.push(error.message));
  const worktrees = {
    "F:\\Alpha": [{path:"F:\\Alpha",branch:"main",isMain:true},{path:"F:\\Alpha-worktrees\\feature",branch:"feature",isMain:false}],
    "F:\\Beta": [{path:"F:\\Beta",branch:"main",isMain:true}],
  };
  const mutations = [];
  const flags = {};
  const flagMutations = [];
  await page.route("http://selection.test/**",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/sessions')return route.fulfill({json:{sessions,runningSessionIds:[]}});
    if(url.pathname==='/api/sessions/flags') {
      if (route.request().method() === "GET") return route.fulfill({ json: { flags } });
      const { sessionId, ...patch } = route.request().postDataJSON();
      flagMutations.push({ sessionId, ...patch });
      const flag = { ...flags[sessionId], ...patch };
      flags[sessionId] = flag;
      return route.fulfill({ json: { flag } });
    }
    const detail=url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if(detail){const info=sessions.find(session=>session.id===detail[1]);return route.fulfill({json:{info,context:{messages:[],entryIds:[]}}});}
    if(/^\/api\/sessions\/[^/]+\/state$/.test(url.pathname))return route.fulfill({json:{running:false,state:{runtime:'idle'}}});
    if(url.pathname==='/api/home')return route.fulfill({json:{home:'C:\\Users\\user'}});
    if(url.pathname==='/api/worktrees') {
      if (route.request().method() !== "GET") {
        const body = route.request().postDataJSON();
        mutations.push({method:route.request().method(),...body});
        if (route.request().method() === "POST") {
          const checkout = {path:body.cwd + "-worktrees\\" + body.branch,branch:body.branch,isMain:false};
          worktrees[body.cwd].push(checkout);
          return route.fulfill({json:{path:checkout.path}});
        }
        if (!body.force) return route.fulfill({status:409,json:{dirty:true}});
        worktrees[body.cwd] = worktrees[body.cwd].filter(wt=>wt.path!==body.path);
        return route.fulfill({json:{success:true}});
      }
      const cwd=url.searchParams.get('cwd');
      const projectRoot=cwd?.includes('Alpha')?'F:\\Alpha':cwd?.includes('Beta')?'F:\\Beta':cwd;
      return route.fulfill({json:{projectRoot,isGit:Boolean(worktrees[projectRoot]),isTopLevel:true,worktrees:worktrees[projectRoot]??[]}});
    }
    if(url.pathname.startsWith('/api/'))return route.fulfill({json:{rooms:[],snapshots:[],sessions:[],sessionIds:[]}});
    if(url.pathname.endsWith('.js'))return route.fulfill({contentType:'text/javascript',body:await readFile(path.join(directory,path.basename(url.pathname)))});
    return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body style="display:flex;margin:0"><div id="root" style="display:flex"></div><script src="/bundle.js"></script></body></html>'});
  });
  await page.goto("http://selection.test/");
  await page.getByRole("treeitem",{name:"Beta existing chat",exact:true}).waitFor();
  for(const id of ['b','p','a2','aw','a']){
    await page.evaluate(()=>{window.states=[]});
    await page.getByRole('treeitem',{name:sessions.find(s=>s.id===id).name,exact:true}).click({timeout:5000}).catch(async cause=>{throw new Error(cause.message+' | '+await page.locator('body').innerText()+' | '+JSON.stringify(await page.evaluate(()=>window.navigation())))});
    await page.waitForFunction(id=>window.navigation().id===id,id);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>window.navigation().id),id,JSON.stringify(await page.evaluate(()=>window.states)));
    const target=sessions.find(s=>s.id===id);
    await page.waitForFunction(cwd=>window.navigation().cwd===cwd,target.projectless?null:target.cwd);
    assert.ok((await page.evaluate(()=>window.states)).every(state=>state.id===id),JSON.stringify(await page.evaluate(()=>window.states)));
    assert.equal(new URL(page.url()).searchParams.get('session'),id);
  }
  const archivableRow = page.getByRole("treeitem", { name: "Alpha second chat", exact: true });
  const archiveButton = archivableRow.getByRole("button", { name: "Archive task", exact: true });
  assert.equal(await archiveButton.count(), 0);
  await archivableRow.hover();
  await archiveButton.waitFor();
  assert.equal(await archivableRow.getByRole("button", { name: "Pin task", exact: true }).isVisible(), true);
  assert.equal(await archivableRow.getByRole("button", { name: "Rename", exact: true }).count(), 0);
  assert.equal(await archivableRow.getByRole("button", { name: "Delete", exact: true }).isVisible(), true);
  const iconPaths = button => button.locator("svg path").evaluateAll(paths => paths.map(path => path.getAttribute("d")));
  const archiveIcon = await iconPaths(archiveButton);
  assert.equal(archiveIcon.length, 3);
  await archivableRow.click({ button: "right" });
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "Rename", exact: true }).waitFor();
  const archiveMenuItem = menu.getByRole("menuitem", { name: "Archive task", exact: true });
  await archiveMenuItem.waitFor();
  assert.deepEqual(await iconPaths(archiveMenuItem), archiveIcon);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });

  const isFlagPatch = response => new URL(response.url()).pathname === "/api/sessions/flags"
    && response.request().method() === "PATCH" && response.ok();
  await Promise.all([page.waitForResponse(isFlagPatch), archiveButton.click()]);
  await archivableRow.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.navigation().id), "a");
  const undoArchive = page.getByRole("button", { name: "Undo", exact: true });
  await Promise.all([page.waitForResponse(isFlagPatch), undoArchive.click()]);
  await archivableRow.waitFor();
  assert.deepEqual(flagMutations, [
    { sessionId: "a2", archived: true },
    { sessionId: "a2", archived: false },
  ]);

  // An older project transition must not overwrite a session chosen while its
  // unsaved-file question is pending.
  await page.evaluate(()=>window.makeDirty());
  await page.evaluate(()=>{void window.startCwdChange('F:\\Beta')});
  await page.waitForFunction(()=>window.confirmations.length>0);
  await page.getByRole('treeitem',{name:'Beta existing chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='b');
  await page.evaluate(async()=>{
    window.confirmations[0](false); await window.pendingCwdChange;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await page.evaluate(()=>window.navigation().id),'b');
  assert.equal(new URL(page.url()).searchParams.get('session'),'b');
  // The dirty-tab confirmation scenario above deliberately leaves its draft.
  // Finish that scenario before testing ordinary worktree navigation.
  await page.evaluate(()=>window.makeClean());
  // The sidebar remains a task list; Git tools follow the selected conversation.
  assert.equal(await page.locator('.project-worktree-section').count(),0);
  const open = async () => { await page.getByRole('button',{name:'Git tools',exact:true}).click(); };
  const dialog = page.getByRole('dialog',{name:'Git tools',exact:true});
  const expand = async (branch='main') => { await dialog.getByRole('button',{name:branch,exact:true}).click(); };
  await open(); await expand();
  await dialog.getByText('Main worktree',{exact:true}).waitFor();
  assert.equal(await dialog.getByText('feature',{exact:true}).count(),0,'Beta does not expose Alpha worktrees');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button',{name:'Git tools',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.getByRole('treeitem',{name:'Alpha existing chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='a');
  await open(); await expand();
  await dialog.getByRole('button',{name:/^feature F:/}).click();
  await page.waitForFunction(()=>window.navigation().newSessionCwd==='F:\\Alpha-worktrees\\feature');
  assert.equal(await page.evaluate(()=>window.navigation().id),null,'worktree selection starts a new chat');
  assert.equal(await page.getByRole('treeitem',{name:'Alpha existing chat',exact:true}).count(),1,'original chat remains');
  await open(); await expand('feature');
  assert.equal(await dialog.getByRole('button',{name:'Remove worktree checkout F:\\Alpha-worktrees\\feature; the branch is kept',exact:true}).isDisabled(),true);
  await dialog.getByRole('button',{name:'main Main worktree F:\\Alpha',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().newSessionCwd==='F:\\Alpha');
  await page.getByRole('treeitem',{name:'Beta existing chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='b');
  await open(); await expand();
  await dialog.getByRole('button',{name:'New worktree…',exact:true}).click();
  await dialog.getByRole('textbox',{name:'Branch name',exact:true}).fill('layout-check');
  await dialog.getByRole('button',{name:'Create and open',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().newSessionCwd==='F:\\Beta-worktrees\\layout-check');
  await open(); await expand('layout-check');
  assert.equal(await dialog.getByRole('button',{name:'Remove worktree checkout F:\\Beta-worktrees\\layout-check; the branch is kept',exact:true}).isDisabled(),true);
  await dialog.getByRole('button',{name:'main Main worktree F:\\Beta',exact:true}).click();
  await open(); await expand();
  await dialog.getByRole('button',{name:'Remove worktree checkout F:\\Beta-worktrees\\layout-check; the branch is kept',exact:true}).click();
  await dialog.getByRole('button',{name:'Remove worktree',exact:true}).click();
  await dialog.getByText(/permanently discards/).waitFor();
  await dialog.getByRole('button',{name:'Discard changes and remove',exact:true}).click();
  // The confirmation and checkout row both contain the branch name until the
  // DELETE settles. Wait for each surface without an ambiguous text locator.
  await dialog.getByRole('alert').waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:/^layout-check F:/}).waitFor({state:'hidden'});
  assert.equal(await dialog.getByText('layout-check',{exact:true}).count(),0);
  assert.deepEqual(mutations,[
    {method:'POST',cwd:'F:\\Beta',branch:'layout-check'},
    {method:'DELETE',cwd:'F:\\Beta',path:'F:\\Beta-worktrees\\layout-check',force:false},
    {method:'DELETE',cwd:'F:\\Beta',path:'F:\\Beta-worktrees\\layout-check',force:true},
  ]);
  await page.keyboard.press('Escape');
  await page.getByRole('treeitem',{name:'Non-Git chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='c');
  assert.equal(await page.getByRole('button',{name:'Git tools',exact:true}).count(),0);
  assert.equal(await page.locator('.project-worktree-section').count(),0);
  // Browser visibility must not leak into another existing or newly created
  // conversation. Preparing panel state does not perform the navigation.
  await page.evaluate(()=>window.preparePanel('browser'));
  await page.waitForFunction(()=>window.panel().open);
  await page.getByRole('treeitem',{name:'Alpha existing chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='a'&&!window.panel().open);
  await page.evaluate(()=>window.preparePanel('browser'));
  await page.waitForFunction(()=>window.panel().open);
  await page.getByRole('button',{name:'New chat',exact:true}).first().click();
  await page.waitForFunction(()=>window.navigation().id===null&&!window.panel().open);
  // Manual reopening is still possible, including in a new conversation.
  await page.evaluate(()=>window.preparePanel('browser'));
  await page.waitForFunction(()=>window.panel().open);
  await page.getByRole('button',{name:'New chat',exact:true}).first().click();
  await page.waitForFunction(()=>!window.panel().open);
  // The navigation policy is specific to the browser, not other workspace tools.
  await page.evaluate(()=>window.preparePanel('files'));
  await page.getByRole('treeitem',{name:'Beta existing chat',exact:true}).click();
  await page.waitForFunction(()=>window.navigation().id==='b');
  assert.deepEqual(await page.evaluate(()=>window.panel()),{open:true,tab:'files'});

  const worktree = sessions.find(session => session.id === "aw");
  await page.getByRole("treeitem", { name: worktree.name, exact: true }).click();
  await page.getByRole("button", { name: `New session in ${worktree.cwd}`, exact: true }).click();
  await page.waitForFunction(cwd => window.navigation().launcherRequest?.project?.cwd === cwd, worktree.cwd);
  const scopedDraft = await page.evaluate(() => window.navigation());
  assert.deepEqual(scopedDraft.launcherRequest.project, { cwd: worktree.cwd, root: worktree.projectRoot });
  assert.equal(scopedDraft.newSessionCwd, null);
  assert.equal(new URL(page.url()).searchParams.has("session"), false);

  const betaMenu = page.getByRole("button", { name: "Project menu for Beta", exact: true });
  const betaName = betaMenu.locator("xpath=ancestor::section[@data-project-drag-root][1]").getByRole("button", { name: "Beta", exact: true });
  await betaName.hover();
  await betaMenu.click();
  await page.getByRole("menuitem", { name: "New chat", exact: true }).click();
  await page.waitForFunction(() => window.navigation().launcherRequest?.project?.root === "F:\\Beta");
  const menuDraft = await page.evaluate(() => window.navigation().launcherRequest);
  assert.ok(menuDraft.key > scopedDraft.launcherRequest.key);
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  assert.equal(await page.evaluate(() => window.navigation().launcherRequest), null);

  await page.getByRole("treeitem", { name: "Alpha existing chat", exact: true }).click();
  await page.waitForFunction(() => window.navigation().project === "F:\\Alpha");
  await page.evaluate(() => window.makeDirty());
  await betaName.hover();
  await page.getByRole("button", { name: "New session in F:\\Beta", exact: true }).click();
  await page.waitForFunction(() => window.navigation().launcherRequest?.project?.root === "F:\\Beta");
  const earlierConfirmations = await page.evaluate(() => window.confirmations.length);
  await page.evaluate(() => window.submitNewProjectChat());
  await page.waitForFunction(count => window.confirmations.length > count, earlierConfirmations);
  assert.deepEqual(await page.evaluate(() => window.navigation().tabs), ["dirty"]);
  await page.evaluate(() => window.confirmations.at(-1)(false));
  await page.waitForFunction(() => window.navigation().project === "F:\\Beta");
  assert.deepEqual(await page.evaluate(() => window.navigation().tabs), ["dirty"]);

  await t.test("late deletion and member saves cannot navigate away from the next room or chat", async () => {
    await page.evaluate(() => window.rooms.select({ id: "one", name: "First" }));
    await page.waitForFunction(() => window.rooms.read().id === "one");
    const first = await page.evaluate(() => window.rooms.read());
    await page.evaluate(() => {
      const { select, deleted, update } = window.rooms;
      select({ id: "two", name: "Second" });
      deleted("one");
      update({ id: "one", name: "Stale save" });
    });
    await page.waitForFunction(k => window.rooms.read().refreshKey === k + 1, first.refreshKey);
    const second = await page.evaluate(() => window.rooms.read());
    assert.deepEqual(second, { ...first, id: "two", name: "Second", refreshKey: first.refreshKey + 1, sessionKey: first.sessionKey + 1 });
    assert.equal(new URL(page.url()).search, "?room=two");
    await page.evaluate(() => window.rooms.update({ id: "two", name: "Current save" }));
    await page.waitForFunction(() => window.rooms.read().name === "Current save");
    await page.evaluate(() => {
      window.rooms.deleted("two");
      window.rooms.update({ id: "two", name: "Deleted" });
    });
    await page.waitForFunction(k => window.rooms.read().refreshKey === k + 1, second.refreshKey);
    const cleared = await page.evaluate(() => window.rooms.read());
    assert.equal(cleared.id, null);
    assert.equal(cleared.sessionKey, second.sessionKey + 1);
    assert.equal(new URL(page.url()).search, "");

    await page.evaluate(() => window.rooms.select({ id: "three", name: "Third" }));
    await page.waitForFunction(() => window.rooms.read().id === "three");
    await page.getByRole("treeitem", { name: "Alpha existing chat", exact: true }).click();
    await page.waitForFunction(() => window.navigation().id === "a");
    const chat = await page.evaluate(() => window.rooms.read());
    await page.evaluate(() => {
      window.rooms.deleted("three");
      window.rooms.update({ id: "three", name: "Stale rename" });
    });
    await page.waitForFunction(k => window.rooms.read().refreshKey === k + 1, chat.refreshKey);
    assert.deepEqual(await page.evaluate(() => window.rooms.read()), { ...chat, id: null, refreshKey: chat.refreshKey + 1 });
    assert.equal(new URL(page.url()).search, "?session=a");
  });
  assert.deepEqual(errors,[]);
});
