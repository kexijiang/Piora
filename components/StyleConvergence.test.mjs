import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

function listCssModules(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listCssModules(full));
    else if (entry.name.endsWith(".module.css")) results.push(full);
  }
  return results;
}

test("search and input containers do not draw 1px inset focus-within box outlines", () => {
  const offenders = [];
  for (const file of listCssModules(componentsDir)) {
    const css = readFileSync(file, "utf8");
    const rulePattern = /([^{}]*:focus-within[^{}]*)\{([^}]*)\}/g;
    let match;
    while ((match = rulePattern.exec(css)) !== null) {
      const selector = match[1].trim();
      const body = match[2];
      // Button-style hidden file inputs (.uploadButton) keep a 2px keyboard focus ring.
      if (selector.includes(".uploadButton:focus-within")) continue;
      if (/\boutline(?:-color)?\s*:/i.test(body)) {
        offenders.push(`${path.relative(componentsDir, file)}: ${selector}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `Found forbidden :focus-within outline rules: ${offenders.join(", ")}`);
});

test("converged dialog search rows keep accessible non-outline focus indication", () => {
  for (const rel of ["ConversationSearchDialog.module.css", "new-session/NewSessionContextMenu.module.css"]) {
    const css = readFileSync(path.join(componentsDir, rel), "utf8");
    const focusBlock = css.match(/:focus-within\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(focusBlock, /box-shadow:/, `${rel} should retain a visible inset focus indicator`);
    assert.doesNotMatch(focusBlock, /\boutline\s*:/, `${rel} must not draw a full-perimeter focus outline`);
  }
});

test("converged cards, segmented controls, theme looks, and desktop extension logs follow borderless layout rules", () => {
  const themeCards = readFileSync(path.join(componentsDir, "CharacterThemeLooks.module.css"), "utf8");
  assert.match(themeCards, /\.grid\s*\{[^}]*repeat\(auto-fill,\s*minmax\(220px,\s*1fr\)\)/);
  assert.match(themeCards, /\.artwork\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/);
  assert.match(themeCards, /\.card\s*\{[^}]*border:\s*0/);

  const settingsPrimitives = readFileSync(path.join(componentsDir, "settings/SettingsPrimitives.module.css"), "utf8");
  assert.match(settingsPrimitives, /\.segmented\s*\{[^}]*border:\s*0/);
  assert.match(settingsPrimitives, /\.button\s*\{[^}]*border:\s*1px solid transparent/);

  const commandCard = readFileSync(path.join(componentsDir, "ChatCommandCard.module.css"), "utf8");
  assert.match(commandCard, /\.card\s*\{[^}]*border:\s*0/);

  const vaultCard = readFileSync(path.join(componentsDir, "CredentialVaultSettings.module.css"), "utf8");
  assert.match(vaultCard, /\.card\s*\{[^}]*border:\s*0/);

  const commandComposer = readFileSync(path.join(componentsDir, "ChatCommandComposer.module.css"), "utf8");
  assert.match(commandComposer, /\.optionsPanel\s*\{[^}]*border:\s*0[^}]*box-shadow:\s*var\(--shadow-popover\)/);

  const desktopExtensions = readFileSync(path.join(componentsDir, "DesktopExtensionsSettings.module.css"), "utf8");
  assert.match(desktopExtensions, /\.extensionCard\s*\{[^}]*background:\s*var\(--bg-panel\)/);
  assert.match(desktopExtensions, /\.log\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/);
});
