import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [guide, shell, picker, contextMenu, chat, settings, general, css] = await Promise.all([
  readFile(new URL("./FirstRunOnboarding.tsx", import.meta.url), "utf8"),
  readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
  readFile(new URL("./NewSessionProjectPicker.tsx", import.meta.url), "utf8"),
  readFile(new URL("./new-session/NewSessionContextMenu.tsx", import.meta.url), "utf8"),
  readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8"),
  readFile(new URL("./SettingsDialog.tsx", import.meta.url), "utf8"),
  readFile(new URL("./settings/GeneralSettingsPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("./FirstRunOnboarding.module.css", import.meta.url), "utf8"),
]);

test("first-run guide covers the real model, project, and first-message path", () => {
  assert.match(guide, /FIRST_RUN_ONBOARDING_STEPS/);
  assert.match(guide, /fetchModelCatalog\(\{/);
  assert.match(guide, /onOpenModels\(\)/);
  assert.match(guide, /onChooseProject\(\)/);
  assert.match(guide, /onPrepareFirstPrompt\(t\("onboarding\.chat\.example"\)\)/);
  assert.match(shell, /onOpenModels=\{\(\) => openSettings\("models"\)\}/);
  assert.match(shell, /onProjectSelected=\{setOnboardingProjectCwd\}/);
  const afterSubmission = shell.match(/onPromptSubmitted=\{\(\) => \{([\s\S]*?)\n\s+\}\}/)?.[1];
  assert.ok(afterSubmission);
  assert.match(afterSubmission, /setOnboardingPromptSubmittedKey\(\(key\) => key \+ 1\);/);
  assert.match(afterSubmission, /if \(selectedSession\?\.id\) notifySessionActivity\(selectedSession\.id\);/);
  assert.match(chat, /onSend=\{handleComposerSend\}/);
});

test("guide resumes safely and existing users are not auto-interrupted", () => {
  assert.match(guide, /fetch\("\/api\/sessions\?view=metadata&presence=1", \{ cache: "no-store" \}\)/);
  assert.match(guide, /sessionCount === null/);
  assert.match(guide, /presentation === "paused"/);
  assert.match(guide, /className=\{styles\.resumePill\}/);
  assert.match(guide, /createFirstRunOnboardingState\("dismissed"/);
  assert.match(settings, /<GeneralSettingsPage[\s\S]*?onOpenOnboarding=\{onOpenOnboarding\}/);
  assert.match(general, /onClick=\{onOpenOnboarding\}[\s\S]*?settings\.firstRunGuideAction/);
  assert.match(shell, /setOnboardingRestartKey/);
});

test("project chooser is explicitly controlled by the guide without duplicating the composer", () => {
  assert.match(picker, /requestKey=\{projectPickerRequestKey\}/);
  assert.match(contextMenu, /if \(requestKey > 0\) \{[\s\S]*?setPanel\("projects"\)[\s\S]*?\}, \[requestKey\]\)/);
  assert.match(picker, /onProjectSelected\?\.\(project\?\.cwd \?\? null\)/);
  assert.equal((picker.match(/<ChatInput\s*\n/g) ?? []).length, 1);
});

test("guide is responsive, keyboard-contained, and follows theme variables", () => {
  assert.match(guide, /useFocusTrap/);
  assert.match(guide, /aria-modal="true"/);
  assert.match(css, /var\(--bg\)/);
  assert.match(css, /var\(--accent\)/);
  assert.match(css, /@media \(max-width: 620px\)/);
  assert.match(css, /prefers-reduced-motion/);
});
