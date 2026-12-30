import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const extension = readFileSync(new URL("../extensions/piora-browser.ts", import.meta.url), "utf8");
const desktopBrowser = readFileSync(new URL("../desktop/src/browser-manager.ts", import.meta.url), "utf8");
const desktopProfiles = readFileSync(new URL("../desktop/src/browser/profiles.ts", import.meta.url), "utf8");
const browserPanel = readFileSync(new URL("../components/workspace/BrowserPanel.tsx", import.meta.url), "utf8");
const browserHome = readFileSync(new URL("../components/workspace/browser/BrowserHome.tsx", import.meta.url), "utf8");
const desktopPreload = readFileSync(new URL("../desktop/src/preload.ts", import.meta.url), "utf8");
const desktopMain = readFileSync(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
const staging = readFileSync(new URL("../scripts/stage-standalone.mjs", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url);
const { FIRST_PARTY_EXTENSIONS } = await jiti.import("./first-party-extensions.ts");
const { nextFollowState } = await jiti.import("./browser-follow.ts");

test("loads the built-in browser with a visible panel and persistent Piora profile", () => {
  assert.equal(
    FIRST_PARTY_EXTENSIONS.some(({ id, fileName, profiles }) => (
      id === "piora:browser"
      && fileName === "piora-browser.ts"
      && profiles.includes("normal")
      && !profiles.includes("device-control")
    )),
    true,
  );
  assert.match(extension, /name: "browser"/);
  assert.match(extension, /launchPersistentContext/);
  assert.match(extension, /browser-profile/);
  assert.match(extension, /context\.cookies\(\)/);
  assert.doesNotMatch(extension, /context\.storageState\(/);
  assert.doesNotMatch(extension, /context\.setStorageState/);
  assert.match(extension, /context\.addCookies\(missing\)/);
  assert.doesNotMatch(extension, /existing\.context\.close/);
  assert.match(extension, /page\.on\("domcontentloaded"/);
  const transientPointerActions = extension.match(/const transientPointerAction = ([^;]+);/)?.[1] ?? "";
  assert.doesNotMatch(transientPointerActions, /mouse_up/);
  assert.match(extension, /getBrowserViewScreenshot/);
  assert.match(extension, /page\.setViewportSize/);
  assert.match(extension, /case "mouse_move"/);
  assert.match(extension, /page\.mouse\.down/);
  assert.match(extension, /page\.mouse\.up/);
  assert.match(extension, /sessions: new Map\(\)/);
  assert.match(extension, /own persistent \$\{APP_DISPLAY_NAME\} profile/);
  assert.match(extension, /applyExtensionPromptGuidance/);
  assert.match(extension, /key:\s*"browser"/);
  assert.match(extension, /selected\.includes\("browser"\)/);
  assert.equal(extension.includes('if (!/(?:https?://|www.'), false);
  assert.match(extension, /independent background Chrome\/Edge browser/);
});

test("packages the extension and Playwright runtime for desktop builds", () => {
  assert.match(staging, /extensions\/piora-browser\.ts/);
  assert.match(staging, /desktop\/src\/browser-agent-logic\.ts/);
  assert.match(staging, /desktop\/src\/browser\/frame-logic\.ts/);
  assert.match(staging, /node_modules", "playwright-core/);
});

test("embeds a live Chromium view inside the existing desktop browser panel", () => {
  assert.match(desktopBrowser, /new WebContentsView/);
  assert.match(desktopProfiles, /persist:piora-browser/);
  assert.match(desktopProfiles, /flushStorageData\(\)/);
  assert.match(desktopProfiles, /cookies\.flushStore\(\)/);
  assert.match(desktopProfiles, /cookies\.on\("changed"/);
  assert.match(desktopBrowser, /defaultDownloadDirectory = app\.getPath\("downloads"\)/);
  assert.match(desktopBrowser, /setDownloadPath\(this\.defaultDownloadDirectory\)/);
  assert.match(desktopBrowser, /BROWSER_PREFERENCES_CHANNEL/);
  assert.match(desktopBrowser, /BROWSER_VIEWPORT_CHANNEL/);
  assert.match(desktopPreload, /browser: Object\.freeze/);
  assert.match(browserPanel, /DesktopBrowserPanel/);
  assert.match(browserPanel, /ScreenshotBrowserPanel/);
  assert.doesNotMatch(browserPanel, /AgentBrowserPanel/);
  assert.match(browserPanel, /getBoundingClientRect/);
  assert.match(browserPanel, /useLayoutEffect/);
  assert.match(browserPanel, /panelActiveRef\.current && readySession === sessionId && !manageTabs && !deviceDragging && !resizingRef\.current\s+&& visible && bounds\.width > 0 && bounds\.height > 0/);
  assert.match(browserPanel, /if \(covered\) viewportSyncRef\.current\?\.suspend\(bounds\)/);
  assert.match(desktopMain, /await desktopBrowserManager\?\.flushStorage\(\)/);
});

test("independent and Agent browser modes keep separate tab ownership", () => {
  assert.doesNotMatch(extension, /desktopBrowserRpcAvailable|requestDesktopBrowser|readBrowserConfig/);
  assert.doesNotMatch(desktopMain, /pi-desktop:browser-request|performAgentAction/);
  assert.doesNotMatch(desktopBrowser, /performAgentAction/);
  assert.match(extension, /const UI_SESSION_ID = "__piora_browser_ui__"/);
  assert.match(extension, /function sessionPages\(session: BrowserSession\)/);
  assert.match(extension, /right sidebar's independent browser/);
  assert.match(desktopBrowser, /sessionId: string/);
  assert.match(desktopBrowser, /displayedSessionId/);
  assert.match(desktopBrowser, /input\.action === "set_session"/);
  assert.match(browserPanel, /action: "set_session"/);
  assert.doesNotMatch(browserPanel, /role="switch" aria-checked=\{followAgent\}/);
  assert.match(browserPanel, /localStorage\.removeItem\(BROWSER_FOLLOW_AGENT_KEY\)/);
  assert.doesNotMatch(browserPanel, /localStorage\.getItem\(BROWSER_FOLLOW_AGENT_KEY\)/);
  assert.match(browserPanel, /<DesktopBrowserPanel linkAgent active=\{active\} bridge=\{desktopBridge\}/);
  assert.match(extension, /action: "wait_for_user"/);
  assert.match(extension, /action: "evaluate_check"/);
  assert.match(extension, /gateDesktopEvaluate\(\{/);
  assert.match(extension, /navigationToken: outcome\.navigationToken/);
  assert.match(extension, /tabId: typeof record\.tabId === "string" \? record\.tabId\.trim\(\) : ""/);
  assert.match(extension, /tabId: pageCheck\.tabId/);
  assert.doesNotMatch(extension, /ctx\.ui\.confirm|readToolPermission/);
  assert.match(extension, /Type\.Literal\("tabs"\)/);
  assert.match(extension, /Type\.Literal\("frames"\)/);
  assert.match(extension, /case "tabs":/);
  assert.match(extension, /case "frames":/);
  assert.match(extension, /capSnapshotText\(text, MAX_SNAPSHOT_CHARS\)/);
  assert.match(extension, /status: "unsupported"/);
  assert.doesNotMatch(extension, /confirmed: Type/);
  assert.doesNotMatch(browserPanel, /useBrowserMode|\/api\/browser\/settings/);
  assert.doesNotMatch(extension, /setRightPanelOpen|onOpenBrowser|BROWSER_VIEWPORT_CHANNEL/);
});

test("session_shutdown idles the desktop browser and never closes its tabs", () => {
  const start = extension.indexOf('api.on?.("session_shutdown"');
  assert.equal(start >= 0, true);
  const handler = extension.slice(start, extension.indexOf("});", start));
  assert.match(handler, /notifyDesktopAgentIdle\(sessionId\)/);
  assert.doesNotMatch(handler, /session_closed/);
  assert.doesNotMatch(handler, /reason === "reload"/);
  assert.doesNotMatch(extension, /session_closed/);
  assert.match(extension, /if \(signal\?\.aborted && sessionId && desktopBackendSelected\(\)\) notifyDesktopAgentIdle\(sessionId\)/);
});

test("clicking the agent tab resumes following and any other tab stops it", () => {
  assert.equal(nextFollowState("tab-agent", "tab-agent"), true);
  assert.equal(nextFollowState("tab-other", "tab-agent"), false);
  assert.equal(nextFollowState("tab-agent", null), false);
  assert.equal(nextFollowState("tab-agent", undefined), false);
  assert.equal(nextFollowState("tab-agent", ""), false);
  assert.match(browserPanel, /nextFollowState\(tab\.id, agentTabId\)/);
  assert.match(browserPanel, /JSON\.stringify\(\{ decision: "cancel", toolCallId \}\)/);
  assert.doesNotMatch(browserPanel, /decision:\s*"continue"/);
  const tabClick = browserPanel.match(/onClick=\{\(\) => \{\s+if \(linkAgent\) \{\s+const follow = nextFollowState[\s\S]*?void act\(\{ action: "switch_tab", tabId: tab\.id \}\);/)?.[0];
  assert.ok(tabClick, "tab clicks must preserve the agent-tab follow decision");
  assert.match(tabClick, /setFollowingAgent\(follow\);\s+followingRef\.current = follow;/);
  assert.doesNotMatch(tabClick, /setFollowingAgent\(false\)/);
  assert.match(browserPanel, /if \(input\.action === "new_tab"\) \{\s+followingRef\.current = false;\s+setFollowingAgent\(false\);/);
});

test("desktop browser unmount disposes its viewport before DOM refs disappear", () => {
  assert.match(browserPanel, /useLayoutEffect\(\(\) => \{\s+const sync = createBrowserViewportSync/);
  assert.match(browserPanel, /return \(\) => \{[^}]*sync\.dispose\(\)/);
  assert.match(browserPanel, /viewportSyncRef\.current\?\.sync/);
  assert.doesNotMatch(browserPanel, /pendingViewportRef|viewportSyncInFlightRef/);
});

test("Chrome onboarding imports bookmarks without reading cookies or passwords", () => {
  assert.match(desktopBrowser, /join\(userData, profile, "Bookmarks"\)/);
  assert.doesNotMatch(desktopBrowser, /Cookies|Login Data|password_value/);
  assert.match(desktopBrowser, /parsed\.roots\?\.bookmark_bar/);
  assert.doesNotMatch(desktopBrowser, /Object\.entries\(parsed\.roots\)/);
  assert.match(desktopBrowser, /type: "folder"/);
  assert.doesNotMatch(desktopBrowser, /MAX_BOOKMARKS|bookmarks\.length >=/);
  assert.match(browserHome, /browser\.importSafety/);
  assert.match(browserPanel, /BROWSER_ONBOARDING_KEY/);
  assert.match(browserPanel, /browserBookmarkBar/);
  assert.match(browserPanel, /bridge\.showBookmarkMenu/);
  assert.doesNotMatch(browserPanel, /browserBookmarkDrawer|function BookmarkTree/);
  assert.match(browserPanel, /profiles\.flatMap\(\(profile\) => profile\.children\)/);
  assert.doesNotMatch(browserPanel, /id: `profile:/);
  assert.doesNotMatch(browserPanel, /bookmarks\.slice\(/);
});

test("login guidance attempts private recovery before handing off", () => {
  assert.match(extension, /Attempt login using available credentials, including typing passwords/);
  assert.match(extension, /it attempts silent SSO and explicitly enabled saved-account login before requesting user input/);
  assert.match(extension, /action: "recover_login"/);
  assert.match(extension, /action: "recover_background_login"/);
  assert.doesNotMatch(extension, /never type passwords|Never type passwords|Do not type secrets|instead of typing a password/);
});
