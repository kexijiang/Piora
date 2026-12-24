import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const { webpack } = require('next/dist/compiled/webpack/webpack.js');
const repo = path.resolve(import.meta.dirname, '../..');

test('workspace chrome preserves native views, per-session layouts, and browser home interactions', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piora-tool-menu-'));
  let browser;
  try {
    await writeFile(path.join(directory, 'ts.cjs'), `const ts=require(${JSON.stringify(require.resolve('typescript'))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, 'css.cjs'), `module.exports=function(s){const prefix=require('node:path').basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`);
    // Real workspace, browser and viewport queue; unrelated panels stay inert.
    const stubs = path.join(directory, 'stubs.tsx');
    await writeFile(stubs, `
const empty = () => null;
export { empty as FileExplorer, empty as FileViewer, empty as TabBar, empty as ReviewPanel,
  empty as CommandPanel, empty as SafeHarmonyPanel, empty as AutomationPanel, empty as SSHPanel,
  empty as DesignToHarmonyPanel, empty as RunChangesPane,
  empty as SideChatTabStripItems, empty as SideChatTabPanels, empty as SideChatMenuEntries, empty as MarkdownBody };
export default () => empty;`);
    await writeFile(path.join(directory, 'entry.tsx'), `
import {useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';
import {I18nProvider} from '@/hooks/useI18n';import {RightPanel} from '@/components/workspace/RightPanel';
import {rightPanelLayoutScope,useRightPanelLayout} from '@/hooks/useRightPanelLayout';
import {useBrowserPanelNavigation} from '@/hooks/useBrowserPanelNavigation';
import {GoalComposerRail} from '@/components/workflow/GoalComposerRail';
import {ProposedPlanCard} from '@/components/workflow/ProposedPlanCard';
import {OPEN_WORKFLOW_PANEL_EVENT} from '@/components/workflow/workflow-events';
import {useLaboratorySettings} from '@/hooks/useLaboratorySettings';
import {APPLICATION_SHORTCUTS,formatShortcutBinding,shortcutMatchesEvent} from '@/lib/keyboard-shortcuts';
const noop=()=>{};
const homeFixture = new URLSearchParams(location.search).has('browser-home');
const sideChat = homeFixture ? {
  enabled: true, canCreate: true, items: [], openIds: [], pendingCreates: [],
  onOpenNew: storage => { window.openedSideChat = storage; },
} : undefined;
const goal = {current:{id:'fixture-goal',kind:'goal',status:'paused',objective:'Fixture goal',turnsUsed:0,turnBudget:2}};
const plan = {type:'toolCall',toolCallId:'fixture-plan',toolName:'piora_submit_plan',input:{title:'Fixture plan'}};
function App(){const[sessionId,setSessionId]=useState('fixture'),[roomId,setRoomId]=useState(null);
const [filePaneLayout,setFilePaneLayout]=useState('split');
const layoutScope=rightPanelLayoutScope(sessionId,roomId);
const selectSession=id=>{setRoomId(null);setSessionId(id);};
const {rightPanelOpen:active,rightPanelTab:tab,rightPanelMaximized:maximized,openRightPanelTools:tools,setRightPanelOpen:setActive,setRightPanelTab:setTab,setRightPanelMaximized:setMaximized,setOpenRightPanelTools:setTools,closeWorkflowTab}=useRightPanelLayout(layoutScope,rightPanelLayoutScope('fixture'),sessionId);
useBrowserPanelNavigation(sessionId,tab,setActive,layoutScope);
const lab=useLaboratorySettings();
const shortcutLabels=Object.fromEntries(APPLICATION_SHORTCUTS.map(item=>[item.id,formatShortcutBinding(item.defaultBinding,false)]));
useEffect(()=>{
  const keyboard=event=>{
    const key=APPLICATION_SHORTCUTS.find(item=>shortcutMatchesEvent(event,item.defaultBinding,false))?.id;
    const id={'navigate.searchFiles':'files','panel.review':'review','panel.browser':'browser'}[key];
    if (id) {event.preventDefault();setTab(id);setActive(true);}
  };
  window.addEventListener('keydown',keyboard);
  return()=>window.removeEventListener('keydown',keyboard);
},[setTab,setActive]);
useEffect(()=>{
  const open=event=>{if(event.detail.sessionId!==sessionId)return;setTab(event.detail.tab);setActive(true);};
  window.addEventListener(OPEN_WORKFLOW_PANEL_EVENT,open);
  return()=>window.removeEventListener(OPEN_WORKFLOW_PANEL_EVENT,open);
},[sessionId,setActive,setTab]);
return <I18nProvider><div style={{display:'flex',flexWrap:'wrap',width:'calc(100% - 305px)',gap:4}}><button id='outside'>Outside</button><button onClick={()=>setActive(v=>!v)}>Toggle panel</button>
<button onClick={()=>selectSession('fixture')}>Session A</button><button onClick={()=>selectSession('second')}>Session B</button>
<button onClick={()=>setRoomId('blue')}>Room Blue</button><button onClick={()=>setSessionId('second')}>Switch member</button>
<button id="design-setting" aria-pressed={lab.designToHarmonyEnabled} onClick={()=>lab.setDesignToHarmonyEnabled(!lab.designToHarmonyEnabled)}>Lab</button></div>
<div style={{height:0,overflow:'visible',position:'absolute',top:0,right:0,width:300,zIndex:1}}>
<ProposedPlanCard block={plan} pending={false} sessionId={sessionId}/>
<GoalComposerRail snapshot={goal} sessionId={sessionId} enabled busy={false} running={false} error={null} onAction={async()=>true} onRefresh={async()=>{}} onOpenEditModal={noop}/>
</div>
<div id='file-panel' data-layout-scope={layoutScope} data-maximized={String(maximized)} style={{height:'calc(100vh - 130px)',marginTop:90,display:active?'flex':'none',flexDirection:'column'}}><RightPanel shortcutLabels={shortcutLabels} activeTab={tab} onActiveTabChange={setTab} openTools={tools} onOpenToolsChange={setTools} onCloseWorkflowTab={closeWorkflowTab} active={active} maximized={maximized} onMaximizedChange={setMaximized} onClosePanel={()=>setActive(false)} cwd={homeFixture ? '/preview/project' : null} sideChat={sideChat} refreshKey={0} filePaneLayout={filePaneLayout} onFilePaneLayoutChange={setFilePaneLayout} fileNavMode='tree' onFileNavModeChange={noop} runFileChanges={null} fileTabs={[]} activeFileTabId={null} canReopenClosedFileTab={false} onSelectFileTab={noop} onCloseFileTab={noop} onCloseOtherFileTabs={noop} onCloseFileTabsToRight={noop} onMoveFileTab={noop} onReopenClosedFileTab={noop} onOpenFile={(path, name) => { window.openedFile = { path, name }; }} onDirtyChange={noop} onRefresh={noop} onMention={noop} onMentions={noop} onMentionLines={noop} selectedAutomationId={null} sessionId={sessionId} capabilities={null}/></div></I18nProvider>}
createRoot(document.getElementById('root')).render(<App/>);`);
    const alias = Object.fromEntries(['../FileExplorer', '../FileViewer', '../TabBar', './ReviewPanel', './CommandPanel', './HarmonyPanel', '../AutomationPanel', './SSHPanel', './design-to-harmony/DesignToHarmonyPanel', './RunChangesPane', '../side-chat/SideChatRightPanelSlots', '../MarkdownBody', 'next/dynamic'].map(name => [name + '$', stubs]));
    const compiler = webpack({ mode: 'development', target: 'web', devtool: false, entry: path.join(directory, 'entry.tsx'), output: { path: directory, filename: 'bundle.js' }, resolve: { extensions: ['.tsx', '.ts', '.js'], modules: ['node_modules', path.join(repo, 'node_modules')], alias: { ...alias, '@': repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, 'ts.cjs') }, { test: /\.css$/, use: path.join(directory, 'css.cjs') }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, 'app/globals.css'), 'utf8')).replace(/^@import.*$/gm, '');
    browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chromium', headless: true });
    for (const locale of ['zh-CN', 'en']) {
      const page = await browser.newPage({ viewport: { width: 700, height: 750 } });
      page.setDefaultTimeout(15_000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(locale => {
        const homeFixture = new URLSearchParams(location.search).has('browser-home');
        localStorage.setItem('pi-locale', locale);
        localStorage.setItem('piora-desktop-browser-onboarding-v1', 'done');
        if (homeFixture) {
          localStorage.setItem('piora-right-panel-layouts-v1', JSON.stringify({
            'session:fixture': { open: true, activeTab: 'browser', openTools: ['browser'] },
          }));
        } else if (!localStorage.getItem('piora-right-panel-layouts-v1') && !localStorage.getItem('piora-right-panel-tab')) {
          if (locale === 'zh-CN') {
            localStorage.setItem('piora-right-panel-layouts-v1', JSON.stringify({
              'session:fixture': { open: true, activeTab: 'goal', openTools: ['plan', 'browser', 'goal'] },
            }));
          } else {
            localStorage.setItem('piora-right-panel-tab', 'browser');
            localStorage.setItem('piora-right-panel-open', 'true');
          }
        }
        window.nativeActions = []; window.nativeViewports = [];
        const state = { sessionId: 'fixture', activeTabId: 'native-tab', url: 'https://example.test/kept-page', title: 'Existing browser tab', tabs: [{ id: 'native-tab', title: 'Existing browser tab', url: 'https://example.test/kept-page' }], canGoBack: false, canGoForward: false, loading: false };
        if (homeFixture) Object.assign(state, { tabs: [], activeTabId: '', url: 'about:blank', title: '' });
        window.browserToolCalls = [];
        window.emitNativeState = () => { state.url = 'https://example.test/redirected'; window.nativeStateListener?.({ ...state }); };
        window.piDesktop = { browser: {
          setViewport: async (bounds, visible) => {
            const layoutScope = document.getElementById('file-panel')?.dataset.layoutScope;
            window.nativeViewports.push({ ...bounds, visible, layoutScope }); window.nativeVisible = visible;
            if (visible && window.delayNextShow) { window.delayNextShow = false; await new Promise(resolve => { window.finishShow = resolve; }); }
          },
          action: async input => {
            window.nativeActions.push(input);
            if (input.action === 'set_session') {
              if (window.delaySession === input.sessionId) {
                delete window.delaySession;
                await new Promise(resolve => { window.finishSession = resolve; });
              }
              state.sessionId = input.sessionId;
            } else if (homeFixture && input.action === 'new_tab') {
              Object.assign(state, { activeTabId: 'blank-tab', tabs: [{ id: 'blank-tab', title: 'about:blank', url: 'about:blank' }] });
            } else if (homeFixture && input.action === 'navigate') {
              Object.assign(state, { url: input.url, tabs: [{ id: state.activeTabId, title: 'Test page', url: input.url }] });
            }
            return { ...state };
          },
          tools: homeFixture ? async (name, payload) => {
            window.browserToolCalls.push({ name, payload });
            return name === 'history' ? [] : null;
          } : undefined,
          getState: async () => ({ ...state }),
          onState: listener => { window.nativeStateListener = listener; return () => { window.nativeStateListener = null; }; },
          onDownload: () => () => {},
          importChromeBookmarks: async () => ({ bookmarkCount: 0, profiles: [] }),
        } };
      }, locale);
      let hidden = [], designToHarmonyEnabled = false;
      await page.route('https://tool-menu.test/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname.endsWith('.js')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(path.join(directory, path.basename(pathname))) });
        if (pathname.startsWith('/fonts/')) return route.fulfill({ status: 404, body: '' });
        const snapshot = { sessionId: 'fixture', revision: 1, mode: 'default', turnBudget: 12, current: null, history: [] };
        if (pathname === '/api/agent/fixture/workflow/plan') return route.fulfill({ json: { plan: null, snapshot } });
        if (pathname === '/api/agent/fixture/workflow') return route.fulfill({ json: snapshot });
        if (pathname === '/api/settings/laboratory') {
          if (route.request().method() === 'PUT') designToHarmonyEnabled = route.request().postDataJSON().designToHarmonyEnabled;
          return route.fulfill({ json: { planGoalEnabled: true, designToHarmonyEnabled } });
        }
        if (pathname === '/api/settings/right-panel-tools') {
          if (route.request().method() === 'PUT') hidden = route.request().postDataJSON().hidden;
          return route.fulfill({ json: { hidden } });
        }
        if (pathname === '/api/file-index') return route.fulfill({ json: { files: ['notes/preview.md'] } });
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset='utf-8'><style>${css}</style><div id='root'></div><script src='/bundle.js'></script>` });
      });
      await page.goto('https://tool-menu.test/');
      const trigger = page.getByRole('button', { name: locale === 'zh-CN' ? '打开工具' : 'Open tool', exact: true });
      const menu = page.getByRole('menu');
      const nativeVisible = visible => page.waitForFunction(expected => window.nativeVisible === expected, visible);
      await nativeVisible(true);
      await page.evaluate(() => { window.delayNextShow = true; window.dispatchEvent(new Event('resize')); });
      await page.waitForFunction(() => typeof window.finishShow === 'function');
      const initialActions = await page.evaluate(() => window.nativeActions);
      await trigger.click(); await menu.waitFor();
      assert.equal(await page.evaluate(() => window.nativeVisible), false, 'opening the menu hides the native view immediately, even with a pending resize');
      assert.equal(await menu.getByRole('menuitem').count(), 8, 'seven default tools plus customization');
      assert.equal(await menu.getByRole('menuitem').last().innerText(), locale === 'zh-CN' ? '自定义…' : 'Customize…');
      for (const item of await menu.getByRole('menuitem').all()) assert.equal(await item.isVisible(), true);
      const mark = await page.evaluate(() => { window.finishShow(); return window.nativeViewports.length; });
      await page.setViewportSize({ width: 520, height: 660 });
      await page.evaluate(() => window.emitNativeState());
      await page.waitForTimeout(300); // Includes the 250ms position reconciliation.
      assert.equal(await page.evaluate(index => window.nativeViewports.slice(index).some(call => call.visible), mark), false, 'late replies, resizing and page events cannot reshow the browser over the menu');
      const output = process.env.PIORA_RIGHT_PANEL_REPORT_DIR ?? path.join(repo, '.verification/tool-menu');
      await mkdir(output, { recursive: true });
      await page.screenshot({ path: path.join(output, `${locale}.png`) });
      await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); await nativeVisible(true);
      await trigger.click(); await nativeVisible(false);
      await page.locator('#outside').click(); await nativeVisible(true);
      await trigger.click(); await nativeVisible(false); await trigger.click(); await nativeVisible(true);
      assert.deepEqual(await page.evaluate(() => window.nativeActions), initialActions, 'opening and closing the menu never reloads or replaces the browser tab');
      await trigger.click();
      await menu.getByRole('menuitem', { name: locale === 'zh-CN' ? '终端' : 'Terminal', exact: true }).click();
      await nativeVisible(false);
      await page.getByRole('tab', { name: locale === 'zh-CN' ? '浏览器' : 'Browser', exact: true }).click();
      await nativeVisible(true);
      await trigger.click(); await nativeVisible(false);
      await page.getByRole('button', { name: 'Toggle panel', exact: true }).click(); await menu.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Toggle panel', exact: true }).click(); await nativeVisible(true);
      assert.equal(await menu.count(), 0, 'reopening the panel cannot restore a stale menu');

      const actionsBeforeDialogs = await page.evaluate(() => window.nativeActions);
      await page.evaluate(() => {
        window.finishShow = undefined;
        window.delayNextShow = true;
        window.dispatchEvent(new Event('resize'));
      });
      await page.waitForFunction(() => typeof window.finishShow === 'function');
      await page.evaluate(() => {
        const portal = document.createElement('div');
        portal.id = 'dialog-portal';
        portal.innerHTML = '<div role="dialog" aria-modal="true" style="position:fixed;top:0;left:0;width:80px;height:20px">Settings</div>';
        document.body.append(portal);
      });
      await nativeVisible(false);
      assert.ok(await page.evaluate(() => window.nativeViewports.at(-1).width > 0), 'temporary suspension retains the measured browser bounds');
      const afterDialog = await page.evaluate(() => {
        const dialog = document.createElement('dialog');
        dialog.id = 'confirmation';
        dialog.textContent = 'Confirmation';
        document.body.append(dialog);
        dialog.showModal();
        document.getElementById('dialog-portal').hidden = true;
        window.finishShow();
        return window.nativeViewports.length;
      });
      await page.setViewportSize({ width: 600, height: 720 });
      await page.evaluate(() => window.emitNativeState());
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(index => window.nativeViewports.slice(index).some(call => call.visible), afterDialog), false,
        'closing one modal and refreshing the viewport cannot cover another modal');
      await page.evaluate(() => document.getElementById('confirmation').close());
      await nativeVisible(true);
      await page.evaluate(() => { document.getElementById('dialog-portal').hidden = false; });
      await nativeVisible(false);
      await page.evaluate(() => document.getElementById('dialog-portal').remove());
      await nativeVisible(true);

      await page.evaluate(() => {
        const popup = document.createElement('div');
        popup.id = 'anchored-popup';
        popup.setAttribute('role', 'menu');
        popup.setAttribute('popover', 'manual');
        popup.style.cssText = 'position:fixed;inset:auto;top:0;left:0;margin:0;width:12px;height:12px';
        document.body.append(popup);
        popup.showPopover();
      });
      await page.locator('#anchored-popup').waitFor();
      assert.equal(await page.evaluate(() => window.nativeVisible), true, 'a menu outside the browser leaves the native page visible');
      await page.evaluate(() => {
        const bounds = window.nativeViewports.findLast(item => item.visible);
        const popup = document.getElementById('anchored-popup');
        popup.style.left = `${bounds.x + 4}px`;
        popup.style.top = `${bounds.y + 4}px`;
      });
      await nativeVisible(false);
      await page.evaluate(() => document.getElementById('anchored-popup').hidePopover());
      await nativeVisible(true);
      await page.evaluate(() => document.getElementById('anchored-popup').showPopover());
      await nativeVisible(false);
      await page.evaluate(() => document.getElementById('anchored-popup').remove());
      await nativeVisible(true);
      assert.deepEqual(await page.evaluate(() => window.nativeActions), actionsBeforeDialogs, 'portals hide the existing view without starting browser navigation');

      const panel = page.locator('#file-panel');
      const toolTabs = panel.getByRole('tablist').first().getByRole('tab');
      const select = name => page.getByRole('button', { name, exact: true }).click();
      const browserLabel = locale === 'zh-CN' ? '浏览器' : 'Browser';
      const terminalLabel = locale === 'zh-CN' ? '终端' : 'Terminal';
      const workflowTabs = panel.locator('#workspace-plan-tab, #workspace-goal-tab');
      const planTab = panel.getByRole('tab', { name: locale === 'zh-CN' ? '计划' : 'Plan', exact: true });
      const goalTab = panel.getByRole('tab', { name: locale === 'zh-CN' ? '目标' : 'Goal', exact: true });
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel, terminalLabel]);
      await page.getByTestId('proposed-plan-open-editor').click();
      await planTab.waitFor();
      await page.getByTestId('plan-side-panel-empty').waitFor();
      assert.equal(await planTab.getAttribute('aria-selected'), 'true');
      await page.getByTestId('goal-rail-open-panel').click();
      await goalTab.waitFor();
      assert.equal(await workflowTabs.count(), 1, 'only the currently viewed details appear in the tab strip');
      await panel.locator('#workspace-goal-tab + button').click();
      await workflowTabs.waitFor({ state: 'detached' });
      assert.equal(await toolTabs.first().getAttribute('aria-selected'), 'true', 'closing Goal returns to the previous tool');
      await page.getByTestId('proposed-plan-open-editor').click();
      await planTab.waitFor();
      await panel.getByRole('tab', { name: terminalLabel, exact: true }).click();
      await workflowTabs.waitFor({ state: 'detached' });
      await panel.getByRole('tab', { name: browserLabel, exact: true }).click();
      await page.getByTestId('goal-rail-open-panel').click();
      await goalTab.waitFor();
      await select('Toggle panel');
      await select('Toggle panel');
      await workflowTabs.waitFor({ state: 'detached' });
      await page.getByTestId('goal-rail-open-panel').click();
      await goalTab.waitFor();
      await select('Session B');
      await panel.waitFor({ state: 'hidden' });
      await select('Toggle panel');
      await trigger.click();
      await menu.getByRole('menuitem', { name: /^SSH/ }).click();
      assert.equal(await toolTabs.count(), 1);
      const ssh = toolTabs.first();
      assert.match(await ssh.textContent(), /^SSH/);
      assert.equal(await ssh.getAttribute('aria-selected'), 'true');
      await page.getByRole('button', { name: locale === 'zh-CN' ? '最大化右侧工作区' : 'Maximize right workspace', exact: true }).click();
      assert.equal(await panel.getAttribute('data-maximized'), 'true');

      await select('Session A');
      await panel.waitFor();
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel, terminalLabel]);
      assert.equal(await toolTabs.first().getAttribute('aria-selected'), 'true');
      assert.equal(await panel.getAttribute('data-maximized'), 'false');
      await select('Toggle panel');
      await select('Session B');
      await panel.waitFor();
      assert.equal(await panel.getAttribute('data-maximized'), 'true');

      await page.reload();
      await panel.waitFor({ state: 'hidden' });
      await select('Session B');
      await panel.waitFor();
      assert.equal(await panel.getAttribute('data-maximized'), 'true');
      assert.equal(await toolTabs.count(), 1);
      assert.equal(await toolTabs.first().getAttribute('aria-selected'), 'true');
      await select('Session A');
      await panel.waitFor({ state: 'hidden' });
      await select('Toggle panel');
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel, terminalLabel]);
      await page.getByTestId('proposed-plan-open-editor').click();
      await planTab.waitFor();
      await page.reload();
      await panel.waitFor();
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel, terminalLabel]);
      assert.equal(await workflowTabs.count(), 0, 'refresh restores the previous regular tabs without Plan or Goal');

      await select('Room Blue');
      await panel.waitFor({ state: 'hidden' });
      await select('Toggle panel');
      await trigger.click();
      await menu.getByRole('menuitem', { name: new RegExp('^' + browserLabel) }).click();
      await nativeVisible(true);
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel]);
      await select('Switch member');
      await panel.waitFor({ state: 'hidden' });
      await nativeVisible(false);
      await select('Toggle panel');
      await nativeVisible(true);
      const resumeViewports = await page.evaluate(() => {
        window.delaySession = 'fixture';
        return window.nativeViewports.length;
      });
      await select('Session A');
      await page.waitForFunction(() => typeof window.finishSession === 'function');
      await nativeVisible(false);
      const showedBeforeSessionReady = await page.evaluate(index => window.nativeViewports.slice(index)
        .some(view => view.layoutScope === 'session:fixture' && view.visible), resumeViewports);
      assert.equal(showedBeforeSessionReady, false, 'the restored layout must wait for its own native browser session');
      await page.evaluate(() => window.finishSession());
      await nativeVisible(true);
      assert.deepEqual(await toolTabs.allTextContents(), [browserLabel, terminalLabel]);

      await checkToolPreferences({ page, locale, output, menu, trigger, panel, select, toolTabs, browserLabel, nativeVisible });
      hidden = [];
      designToHarmonyEnabled = false;
      await page.evaluate(() => {
        localStorage.removeItem('piora-right-panel-layouts-v1');
        localStorage.setItem('piora-right-panel-tab', 'plan');
        localStorage.setItem('piora-right-panel-open', 'true');
      });
      await page.reload();
      await panel.waitFor();
      assert.equal(await toolTabs.count(), 0, 'legacy global Plan selection does not become a regular tab');

      await page.setViewportSize({ width: 840, height: 900 });
      await page.goto('https://tool-menu.test/?browser-home');
      const home = page.locator('[data-browser-home]');
      const search = home.getByRole('combobox');
      const text = (zh, en) => locale === 'zh-CN' ? zh : en;
      await home.getByRole('heading', { name: text('打开', 'Open'), exact: true }).waitFor();
      assert.equal(await search.evaluate(input => new Promise(resolve => requestAnimationFrame(() => resolve(input === document.activeElement)))), true);
      assert.equal(await page.locator('#workspace-browser').getByRole('combobox').count(), 1);
      assert.match(await search.getAttribute('placeholder'), /搜索文件|Find files/);
      const cards = home.getByRole('group', { name: text('浏览器主页快捷入口', 'Browser home shortcuts') }).getByRole('button');
      const labels = [text('侧边对话', 'Side chat'), text('变更', 'Changes'), terminalLabel, text('项目文件', 'Project files')];
      assert.deepEqual(await cards.allTextContents(), labels);
      const cardRows = () => cards.evaluateAll(buttons => new Set(buttons.map(button => button.getBoundingClientRect().top)).size);
      assert.equal(await cardRows(), 1, 'wide home arranges four actions on one row');
      assert.ok(await page.evaluate(() => window.nativeActions.length > 0 && window.nativeActions.every(item => item.action === 'set_session')));
      await panel.screenshot({ path: path.join(output, `${locale}-browser-home-light.png`) });

      const library = home.locator('[data-browser-menu-trigger]');
      await library.click();
      const menuRequest = await page.evaluate(() => window.browserToolCalls.find(({ name }) => name === 'menu'));
      assert.equal(menuRequest.payload.target.tabId, '', 'the browser menu is available even before the first tab is allocated');
      await home.getByRole('button', { name: labels[0], exact: true }).click();
      assert.equal(await page.evaluate(() => window.openedSideChat), 'attached');
      for (const [label, id] of [[labels[1], 'review'], [labels[2], 'commands'], [labels[3], 'files']]) {
        await home.getByRole('button', { name: label, exact: true }).click();
        assert.equal(await page.locator(`#workspace-${id}-tab`).getAttribute('aria-selected'), 'true');
        await page.locator('#workspace-browser-tab').click();
      }
      await cards.first().waitFor();
      const cardPositions = await cards.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
      assert.equal(cardPositions.length, labels.length, 'the restored browser home shows all shortcuts before searching');
      await search.fill('preview');
      const file = home.getByRole('option', { name: /preview\.md/ });
      await file.waitFor();
      assert.deepEqual(await cards.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top)), cardPositions, 'search suggestions overlay the card area');
      await search.press('ArrowDown');
      assert.equal(await file.getAttribute('aria-selected'), 'true');
      await search.press('Enter');
      assert.deepEqual(await page.evaluate(() => window.openedFile), { path: '/preview/project/notes/preview.md', name: 'preview.md' });
      await page.locator('#workspace-browser-tab').click();

      const light = await home.evaluate(element => getComputedStyle(element).backgroundColor);
      await page.setViewportSize({ width: 400, height: 760 });
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      assert.equal(await cardRows(), 2, 'narrow home arranges actions into two rows');
      assert.ok(await home.evaluate(element => element.scrollWidth <= element.clientWidth));
      assert.notEqual(await home.evaluate(element => getComputedStyle(element).backgroundColor), light);
      await panel.screenshot({ path: path.join(output, `${locale}-browser-home-dark-compact.png`) });
      await panel.getByRole('button', { name: text('新标签页', 'New tab'), exact: true }).click();
      const nativeTabs = panel.getByRole('tablist', { name: text('浏览器标签页', 'Browser tabs') });
      await nativeTabs.getByRole('tab', { selected: true }).waitFor();
      assert.equal(await nativeTabs.getByRole('tab', { selected: true }).innerText(), text('新标签页', 'New tab'));
      const url = 'https://example.test/open-from-browser-home';
      await search.fill(url);
      await search.press('Enter');
      await home.waitFor({ state: 'detached' });
      await nativeVisible(true);
      assert.equal(await page.locator('#workspace-browser').getByRole('combobox').inputValue(), url);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});

async function checkToolPreferences({ page, locale, output, menu, trigger, panel, select, toolTabs, browserLabel, nativeVisible }) {
  const label = (zh, en) => locale === 'zh-CN' ? zh : en;
  const customize = async () => {
    await trigger.click();
    await menu.getByRole('menuitem', { name: label('自定义…', 'Customize…') }).click();
  };
  const check = name => menu.getByRole('menuitemcheckbox', { name, exact: true });
  const entry = name => menu.getByRole('menuitem', { name, exact: true });
  const done = () => entry(label('完成', 'Done')).click();
  const design = label('设计转鸿蒙', 'Design to Harmony');
  const review = label('审阅', 'Review');
  const files = label('文件', 'Files');
  const lab = page.locator('#design-setting');
  const saved = () => page.waitForResponse(r => r.url().endsWith('/api/settings/right-panel-tools') && r.request().method() === 'PUT');
  await trigger.click();
  await page.keyboard.press('End');
  assert.equal(await entry(label('自定义…', 'Customize…')).evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  await nativeVisible(false);
  assert.equal(await menu.getByRole('menuitemcheckbox').count(), 8, 'permanent tools only');
  assert.equal(await check(design).isDisabled(), true);
  assert.match(await check(design).innerText(), /实验室|Laboratory/);
  assert.equal(await check(browserLabel).locator('kbd').innerText(), 'Ctrl+T');
  assert.equal(await check(review).locator('kbd').innerText(), 'Ctrl+Shift+G');
  assert.equal(await check(files).locator('kbd').innerText(), 'Ctrl+P');
  await menu.getByRole('menuitemcheckbox').first().waitFor();
  await page.screenshot({ path: path.join(output, locale + '-customize.png') });
  await check(browserLabel).click();
  assert.equal(await check(browserLabel).getAttribute('aria-checked'), 'false');
  assert.equal(await panel.locator('#workspace-browser-tab').count(), 0);
  assert.equal(await panel.getByRole('button', { name: browserLabel, exact: true }).count(), 0);
  assert.equal(await panel.getByRole('button', { name: files, exact: true }).count(), 1, 'hiding the active tool returns to Home');
  await check(review).click();
  await Promise.all([saved(), check(files).click()]);
  await done();
  for (const name of [browserLabel, review, files, design]) assert.equal(await entry(name).count(), 0);
  await page.keyboard.press('Escape');
  await select('Session B');
  await trigger.click();
  assert.equal(await entry(browserLabel).count(), 0, 'the next session uses the same preference');
  await page.keyboard.press('Escape');
  await select('Session A');
  // A stale local layout must not start the hidden native browser on reload.
  await page.evaluate(() => {
    const key = 'piora-right-panel-layouts-v1';
    const saved = JSON.parse(localStorage.getItem(key));
    saved['session:fixture'] = { open: true, activeTab: 'browser', openTools: ['browser', 'files'] };
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.route('**/api/settings/right-panel-tools', async route => {
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.fallback();
  }, { times: 1 });
  await page.reload();
  await panel.waitFor();
  await customize();
  await menu.locator('[role="menuitemcheckbox"]:enabled').first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.nativeActions), [], 'restoring hidden tabs does not activate the browser');
  assert.equal(await toolTabs.count(), 0);
  for (const name of [browserLabel, review, files]) assert.equal(await check(name).getAttribute('aria-checked'), 'false');
  await page.keyboard.press('Escape');

  for (const [key, id, name] of [['Control+Shift+g', 'review', review], ['Control+p', 'files', files], ['Control+t', 'browser', browserLabel]]) {
    await Promise.all([saved(), page.keyboard.press(key)]);
    await panel.locator('#workspace-' + id + '-tab[aria-selected="true"]').waitFor();
    await trigger.click();
    await entry(name).waitFor();
    await page.keyboard.press('Escape');
  }
  await page.reload();
  await nativeVisible(true);
  await trigger.click();
  for (const name of [browserLabel, review, files]) await entry(name).waitFor();
  await page.keyboard.press('Escape');
  await lab.click();
  await page.locator('#design-setting[aria-pressed="true"]').waitFor();
  await customize();
  assert.equal(await check(design).isEnabled(), true);
  assert.equal(await check(design).getAttribute('aria-checked'), 'true');
  await Promise.all([saved(), check(design).click()]);
  await done();
  assert.equal(await entry(design).count(), 0, 'Laboratory cannot override the user preference');
  await page.keyboard.press('Escape');
  await customize();
  await check(design).click();
  await done();
  await entry(design).click();
  await panel.locator('#workspace-design-tab[aria-selected="true"]').waitFor();
  await customize();
  for (const row of await menu.getByRole('menuitemcheckbox').all()) {
    if (await row.getAttribute('aria-label') !== design) await row.click();
  }
  assert.equal(await check(design).isDisabled(), true, 'the last available tool cannot be hidden');
  await done();
  assert.equal(await menu.getByRole('menuitem').count(), 2);
  await page.keyboard.press('Escape');
  await lab.click();
  await page.locator('#design-setting[aria-pressed="false"]').waitFor();
  assert.equal(await toolTabs.count(), 0);
  await panel.getByRole('button', { name: files, exact: true }).waitFor();
  await customize();
  assert.equal(await check(files).isDisabled(), true, 'switching off the last experimental tool still leaves a launcher');
  assert.equal(await check(design).isDisabled(), true);
  await page.route('**/api/settings/right-panel-tools', route => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await check(review).click();
  await menu.getByRole('alert').waitFor();
  assert.equal(await check(files).getAttribute('aria-checked'), 'true');
  assert.equal(await check(review).getAttribute('aria-checked'), 'true');
  await Promise.all([saved(), check(review).click()]);
  assert.equal(await menu.getByRole('alert').count(), 0);
  await page.keyboard.press('Escape');
}
