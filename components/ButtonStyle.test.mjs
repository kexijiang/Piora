import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("all project buttons inherit a steady hover, press, focus, and disabled baseline without press/hover jitter", async () => {
  const [css, workspaceCss, backgroundCss, companionCss, onboardingCss] = await Promise.all([
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("./workspace/WorkspacePanel.module.css", import.meta.url), "utf8"),
    readFile(new URL("./BackgroundSettings.module.css", import.meta.url), "utf8"),
    readFile(new URL("./CompanionSettingsDialog.module.css", import.meta.url), "utf8"),
    readFile(new URL("./FirstRunOnboarding.module.css", import.meta.url), "utf8"),
  ]);
  assert.match(css, /button:not\(:disabled\):hover[\s\S]*background-image:[\s\S]*color-mix\(in srgb, var\(--text\) 6%/);
  assert.match(css, /button:not\(:disabled\):active\s*\{[^}]*background-image:[\s\S]*color-mix\(in srgb, var\(--text\) 9%/);
  assert.doesNotMatch(css, /button:not\(:disabled\):active\s*\{[^}]*transform:/);
  assert.doesNotMatch(css, /:active(?::not\(:disabled\))?\s*\{[^}]*transform:\s*(?:scale|translate)/);
  assert.doesNotMatch(css, /\.composer-surface:focus-within\s*\{[^}]*transform:/);
  assert.doesNotMatch(css, /\.chat-scroll-to-bottom:hover\s*\{[^}]*transform:/);
  assert.doesNotMatch(workspaceCss, /\.toolLauncher\s*>\s*button:hover\s*\{[^}]*padding/);
  assert.doesNotMatch(backgroundCss, /\.presetButton:hover[^{]*\{[^}]*transform:/);
  assert.doesNotMatch(companionCss, /\.petChoice:hover\s*\{[^}]*transform:/);
  assert.doesNotMatch(onboardingCss, /\.resumePill:hover[^{]*\{[^}]*transform:/);
  assert.match(css, /button:focus-visible[\s\S]*outline:/);
  assert.match(css, /button:disabled[\s\S]*cursor:\s*not-allowed/);
});

test("the shared danger variant retains a filled and contrasting button style", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.ui-button\[data-variant="danger"\]\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--status-failed\) 80%, black\);[^}]*color:\s*#fff/);
  assert.match(css, /\.ui-button\[data-variant="danger"\]:hover:not\(:disabled\)/);
});

test("the shared theme accent does not change neutral primary buttons", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.ui-button\[data-variant="accent"\]\s*\{[^}]*background: var\(--accent\);[^}]*color: var\(--bg\)/);
  assert.match(css, /\.ui-button\[data-variant="accent"\]:hover:not\(:disabled\)\s*\{[^}]*background: var\(--accent-hover\)/);
  assert.match(css, /\.ui-button\[data-variant="primary"\]\s*\{[^}]*background: var\(--btn-primary-bg\)/);
});
