import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";
const { persistentChatInputOptions } = await createJiti(import.meta.url).import("../lib/chat-command-input.ts");

const picker = await readFile(new URL("./NewSessionProjectPicker.tsx", import.meta.url), "utf8");
const contextMenu = await readFile(new URL("./new-session/NewSessionContextMenu.tsx", import.meta.url), "utf8");
const launcher = await readFile(new URL("./NewSessionLauncher.tsx", import.meta.url), "utf8");
const chatInput = await readFile(new URL("./ChatInput.tsx", import.meta.url), "utf8");
const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const shell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const launchTypes = await readFile(new URL("./new-session-types.ts", import.meta.url), "utf8");
const navigation = await readFile(new URL("./sidebar/SidebarNavigation.tsx", import.meta.url), "utf8");
const taskRow = await readFile(new URL("./sidebar/TaskRow.tsx", import.meta.url), "utf8");
const backgrounds = await readFile(new URL("../app/theme-backgrounds.css", import.meta.url), "utf8");
const sidebarCss = await readFile(new URL("./SessionSidebar.module.css", import.meta.url), "utf8");

test("landing commands keep explicit follow-up and durable identity through the handoff without requiring a model", async () => {
  const callbacks = picker.slice(picker.indexOf("  const handleLandingSend = useCallback"), picker.indexOf("  const modelsUnavailable"));
  const calls = [];
  const env = { gitBusyRef: { current: false }, worktree: null, t: key => key, changeGitBusy: () => {}, toolPermission: { mode: "ask" }, permissionSavingRef: { current: false }, useCallback: callback => callback, selectedProject: null, projectReady: true, projectlessCwd: "F:/workspace", selectedModel: null, launchReady: false, systemPromptSelection: null,
    createLaunchId: () => "launch-id", persistentChatInputOptions, savePendingPrompt: async record => calls.push(["saved", record]), onLaunch: request => calls.push(["launch", request]) };
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const send = new Function("env", `with(env) { ${js}; return handleLandingSend; }`)(env);
  assert.equal(await send("/name 新任务", undefined, undefined, id => calls.push(["durable", id]), undefined, { afterPrompt: "随后提问" }), true);
  assert.deepEqual(calls.map(call => call[0]), ["saved", "durable", "launch"]);
  assert.equal(calls[0][1].draft.commandInput.afterPrompt, "随后提问");
  assert.equal(calls[2][1].prompt.commandInput.submissionId, "launch-id");
  assert.equal(calls[2][1].prompt.commandInput.afterPrompt, "随后提问");
  assert.equal(calls[2][1].prompt.id, "launch-id");
  assert.equal(calls[2][1].prompt.permissionMode, "ask");
  assert.equal(await send("普通问题"), false);
});

test("initial command handoff forwards options and restores a failed send without an unhandled rejection", async () => {
  const callbacks = chatWindow.slice(chatWindow.lastIndexOf("  useEffect(() => {", chatWindow.indexOf("    if (!laboratory.ready || !isNew || !initialPrompt")), chatWindow.indexOf("  const [commandExecutionDialog"));
  for (const outcome of [true, false, "reject", "not-ready"]) {
    const sends = [], restored = [];
    let submitted = 0;
    const initialPrompt = { id: "launch-id", message: "/name task", commandInput: { submissionId: "launch-id", afterPrompt: "question" }, files: [] };
    const env = { useEffect: effect => effect(), laboratory: { ready: outcome !== "not-ready" }, isNew: true, initialPrompt, sessionBusy: false, isAutoModelSelection: true, locallyClaimedInitialPromptRef: { current: null },
      claimInitialPrompt: () => true, chatInputRef: { current: { restoreCommandDraft: draft => restored.push(draft) } }, persistentChatInputOptions,
      handleSend: async (...args) => { sends.push(args); if (outcome === "reject") throw new Error("failed"); return outcome; }, onPromptSubmitted: () => { submitted++; } };
    const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
    new Function("env", `with(env) { ${js} }`)(env);
    await new Promise(resolve => setImmediate(resolve));
    if (outcome === "not-ready") {
      assert.equal(sends.length, 0, "initial Plan/Goal handoff waits for confirmed laboratory settings");
      assert.equal(env.locallyClaimedInitialPromptRef.current, null);
      continue;
    }
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0][5], initialPrompt.commandInput);
    assert.equal(submitted, outcome === true ? 1 : 0);
    if (outcome !== true) {
      assert.equal(restored[0].commandInput.afterPrompt, "question");
      assert.equal(restored[0].commandInput.submissionId, undefined);
      assert.deepEqual(restored[0].retryOfPromptIds, ["launch-id"]);
    }
  }
});

test("the new-task composer exposes workflows and durably hands off the selected mode and budget", async () => {
  assert.match(picker, /workflow=\{laboratory.planGoalEnabled \? \{ mode: "agent", turnBudget: DEFAULT_WORKFLOW_TURN_BUDGET \} : undefined\}/);
  assert.match(picker, /sendDisabled=\{!laboratory.ready/);
  const callbacks = picker.slice(picker.indexOf("  const handleLandingSend = useCallback"), picker.indexOf("  const modelsUnavailable"));
  const calls = [];
  const env = { gitBusyRef: { current: false }, worktree: null, t: key => key, changeGitBusy: () => {}, toolPermission: { mode: "auto" }, permissionSavingRef: { current: false }, useCallback: callback => callback, selectedProject: null, projectReady: true, projectlessCwd: "F:/workspace", selectedModel: { provider: "fixture", id: "fixture" }, launchReady: true, systemPromptSelection: { mode: "default" },
    createLaunchId: () => "workflow-launch", persistentChatInputOptions, savePendingPrompt: async record => calls.push(["saved", record]), onLaunch: request => calls.push(["launch", request]) };
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const send = new Function("env", `with(env) { ${js}; return handleLandingSend; }`)(env);
  for (const mode of ["plan", "goal"]) {
    calls.length = 0;
    const workflow = { mode, turnBudget: 7 };
    assert.equal(await send("Implement and verify", undefined, undefined, id => calls.push(["durable", id]), undefined, { workflow }), true);
    assert.deepEqual(calls.map(call => call[0]), ["saved", "durable", "launch"]);
    assert.deepEqual(calls[0][1].draft.commandInput.workflow, workflow);
    assert.deepEqual(calls[2][1].prompt.commandInput.workflow, workflow);
    assert.equal(calls[2][1].prompt.commandInput.submissionId, "workflow-launch");
  }
});

test("new tasks start from one production composer with progressive context controls", () => {
  assert.match(shell, /const effectiveNewSessionCwd = newSessionCwd;/);
  assert.match(shell, /<NewSessionProjectPicker/);
  assert.match(navigation, /onRequestNewSession\(\)/);

  assert.match(picker, /<NewSessionLauncher/);
  assert.match(picker, /<ChatInput/);
  assert.match(picker, /variant="launcher"/);
  assert.match(picker, /contextControl=\{\([\s\S]*?<NewSessionContextMenu/);
  assert.match(picker, /toolbarControl=\{\(\s*<SystemPromptSelector[\s\S]*?selection=\{systemPromptSelection\}[\s\S]*?onChange=\{setSystemPromptSelection\}/);
  assert.doesNotMatch(picker, /<textarea|<select|stepNumber|会话准备|准备好模型和项目/);
  assert.match(launcher, /t\("newSession\.title"\)/);
  assert.doesNotMatch(launcher, /StarterCards|newSession\.description|newSession\.projectDescription/);

  assert.match(picker, /fetchModelCatalog\(\{/);
  assert.match(picker, /useLandingSlashCommands\(selectedProject\?\.cwd \?\? null\)/);
  assert.match(picker, /slashCommands=\{slashCommands\}[\s\S]*?commandCatalog=\{commandCatalog\}[\s\S]*?onLoadSlashCommands=\{projectReady \? loadSlashCommands : undefined\}/);
  assert.match(picker, /cwd: requestCwd/);
  assert.match(picker, /const preferred = data\.defaultModel/);
  assert.match(picker, /const first = nextModels\[0\]/);
  assert.match(picker, /buildSessionProjectGroups/);
  assert.match(picker, /sessions\.filter\(\(session\) => !session\.projectless\)/);
  assert.match(picker, /new-task:\$\{createLaunchId\(\)\}/);
});

test("global new-session actions open the project-selectable launcher", () => {
  const requestHandler = shell.slice(
    shell.indexOf("const handleRequestNewSession"),
    shell.indexOf("const handleNewSessionLaunch"),
  );
  assert.match(requestHandler, /setSelectedSession\(null\)/);
  assert.match(requestHandler, /setNewSessionCwd\(null\)/);
  assert.match(requestHandler, /setInitialSessionRestored\(true\)/);
  assert.match(requestHandler, /setLauncherRequest\([\s\S]*?project \? \{[^}]*project \} : null/);
  assert.doesNotMatch(requestHandler, /chat-workspace|handleNewSession/);
  assert.match(shell, /case "new-session":\s*handleRequestNewSession\(\)/);
  assert.match(shell, /<NewSessionProjectPicker[\s\S]*?activeCwd=\{activeCwd\}[\s\S]*?initialProject=\{launcherRequest\?\.project\}/);
  assert.match(shell, /const handleNewSessionInCurrentProject[\s\S]*?handleRequestNewSession\(\{ cwd: currentProjectCwd, root: currentProjectPath \?\? currentProjectCwd \}\)/);
  assert.match(navigation, /if \(onRequestNewSession\) \{\s*onRequestNewSession\(\)/);
});

test("new conversations default to projectless and keep workspace selection optional", () => {
  assert.match(chatInput, /const accepted = [\s\S]*?await onSend\(/);
  assert.match(chatInput, /clearSubmittedDraft\(\);[\s\S]*?if \(accepted === false\) \{ restoreSubmittedDraft\(\); return; \}/);
  assert.match(picker, /fetch\("\/api\/chat-workspace"/);
  assert.match(picker, /initialProject = null/);
  assert.match(picker, /const \[selectedProject, setSelectedProject\] = useState\(initialProject\)/);
  assert.match(picker, /const cwd = selectedProject\?\.cwd \?\? projectlessCwd/);
  assert.match(picker, /let projectRoot = selectedProject\?\.root \?\? null/);
  assert.match(contextMenu, /onClick=\{\(\) => choose\(null\)\}/);
  assert.match(contextMenu, /t\("newSession\.projectless"\)/);
  assert.doesNotMatch(picker, /setSubmitAfterProjectSelection|setProjectRequired/);
  assert.match(launchTypes, /projectRoot: string \| null/);
  assert.match(shell, /if \(request\.projectRoot\)[\s\S]*?setActiveCwd\(null\)/);
  assert.match(picker, /onLaunch\(\{[\s\S]*?prompt: \{[\s\S]*?message,[\s\S]*?images,[\s\S]*?files/);
  assert.match(picker, /systemPromptSelection/);
  assert.doesNotMatch(picker, /prompt: \{[\s\S]*?options/);

  assert.match(shell, /newSessionInitialPrompt/);
  assert.match(shell, /claimNewSessionInitialPrompt/);
  assert.match(shell, /lastClaimedInitialPromptRef/);
  assert.match(shell, /initialPrompt=\{newSessionInitialPrompt\}/);
  assert.match(chatWindow, /claimInitialPrompt\(initialPrompt\.id\)/);
  assert.match(chatWindow, /void handleSend\([\s\S]*?initialPrompt\.message,[\s\S]*?initialPrompt\.images,[\s\S]*?initialPrompt\.files/);
  assert.doesNotMatch(shell, /pendingLandingDraftRef|pendingLandingModelRef/);
  assert.match(picker, /const modelsUnavailable = !modelsLoading && models\.length === 0/);
  assert.match(picker, /projectError \|\| \(!selectedProject && projectlessError\) \|\| modelsUnavailable/);
  assert.match(picker, /modelError=\{models\.length > 0 \? modelsError : null\}/);
  assert.match(contextMenu, /data-session-context-backdrop/);
});

test("project browsing is selection-only and cancellation preserves projectless mode", async () => {
  const [preload, desktopMain] = await Promise.all([
    readFile(new URL("../desktop/src/preload.ts", import.meta.url), "utf8"),
    readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8"),
  ]);
  assert.match(picker, /window\.piDesktop\?\.selectDirectory/);
  assert.match(picker, /const selected = await selectDirectory\(\)/);
  assert.doesNotMatch(picker, /setSubmitAfterProjectSelection|pendingSubmissionClaimedRef/);
  assert.match(picker, /<DirectoryPicker/);
  const access = await readFile(new URL("./new-session/project-access.ts", import.meta.url), "utf8");
  assert.match(access, /fetch\("\/api\/cwd\/validate"/);
  assert.match(picker, /await validateProjectDirectory\(candidate\)/);
  assert.match(picker, /await validateProjectDirectory\(requestCwd, controller.signal\)[\s\S]*?return fetchModelCatalog\(/);
  assert.doesNotMatch(picker, /onNewSession|pendingLanding|openProjectPicker/);
  assert.match(preload, /selectDirectory\(\)[\s\S]*pi:directory-picker/);
  assert.match(desktopMain, /DIRECTORY_PICKER_CHANNEL[\s\S]*showOpenDialog[\s\S]*openDirectory/);
});

test("new chat keeps the right workspace toggle available before project selection", () => {
  assert.match(shell, /!settingsDialogOpen && \(\s*<div className="conversation-toolbar-actions">/);
  assert.match(shell, /\{showChat \? \([\s\S]*<GitToolsPopover[\s\S]*\) : null\}[\s\S]*right-panel-toggle/);
});

test("conversation chrome and rooms share the configured background", () => {
  assert.match(backgrounds, /data-app-background-active="true"\] \.app-topbar \{\s*background: transparent/s);
  assert.match(backgrounds, /\.room-workspace-header/);
  assert.match(backgrounds, /\.room-workspace-details/);
  assert.match(backgrounds, /data-app-background-active="true"\] \.sidebar-projects-header \{[\s\S]*?background: transparent/s);
  assert.match(sidebarCss, /\.chatSection \{[\s\S]*?background: transparent/);
});

test("pinned sessions use a passive badge and brand search opens the search dialog", () => {
  assert.match(taskRow, /title=\{t\("sidebar\.pinned"\)\}/);
  assert.match(taskRow, /name="pushpin"/);
  assert.doesNotMatch(taskRow, /data-pinned-actions/);
  const brandActions = navigation.match(/<div className=\{styles\.brandActions\}>([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.match(brandActions, /onClick=\{onOpenConversationSearch\}[\s\S]*?name="search"/);
  assert.doesNotMatch(navigation.match(/<nav[\s\S]*?<\/nav>/)?.[0] ?? "", /name="search"/);
  assert.match(brandActions, /name="setting"/);
});

test("launcher composer refreshes model provider names after Settings edits", () => {
  assert.match(shell, /<NewSessionProjectPicker[\s\S]*?modelsRefreshKey=\{modelsRefreshKey\}/);
  assert.match(shell, /onModelsChanged=\{\(\) => \{ clearModelCatalogCache\(\); setModelsRefreshKey/);
  assert.match(picker, /MODEL_PROVIDER_NAMES_CHANGED/);
  assert.match(picker, /settingsRevision: modelsRefreshKey/);
});
