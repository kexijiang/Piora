import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function openBrowserPreviewLab(page, waitUntil, expected) {
  const settings = page.getByRole("dialog", { name: /^(Settings|设置)$/ });
  if (!await settings.isVisible()) await page.getByRole("button", { name: /^(Settings|设置)$/ }).click();
  await settings.getByTestId("settings-laboratory").click();
  const toggle = settings.locator('[data-settings-id="laboratory.browserPreview"]')
    .getByTestId("laboratory-browser-preview-toggle")
    .and(settings.getByRole("switch", { name: /^(Preview the browser in chat|在聊天中预览浏览器)$/ }));
  await toggle.waitFor();
  await waitUntil(() => toggle.isEnabled(), "laboratory preferences loaded");
  assert.equal(await toggle.isChecked(), expected);
  const persisted = await page.evaluate(async () => {
    const response = await fetch("/api/settings/laboratory", { cache: "no-store" });
    if (!response.ok) throw new Error("Laboratory preferences unavailable: " + response.status);
    return (await response.json()).browserPreviewEnabled;
  });
  assert.equal(persisted, expected);
  return {
    settings,
    async togglePreview() {
      const [saved] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === "/api/settings/laboratory"
          && response.request().method() === "PUT" && response.request().postDataJSON()?.browserPreviewEnabled === !expected),
        expected ? toggle.press("Space") : toggle.click(),
      ]);
      assert.equal(saved.status(), 200);
      assert.equal((await saved.json()).browserPreviewEnabled, !expected);
      await waitUntil(async () => await toggle.isEnabled() && await toggle.isChecked() === !expected,
        "laboratory browser preview save reflected in the switch");
    },
  };
}

// The browser and vault now share the flat SettingsSection layout. Check
// visible rows and their separators, including the rows inside the form/list.
async function assertSections(root, expectedRows) {
  const sections = await root.locator('[class*="sectionCard"]').evaluateAll(elements => elements.map(element => {
    const style = getComputedStyle(element);
    const { left, right } = element.getBoundingClientRect();
    const separators = [...element.children].map(row => getComputedStyle(row).borderBottom);
    const form = element.querySelector("form");
    if (form) for (const row of [...form.children].slice(1)) separators.push(getComputedStyle(row).borderTop);
    for (const row of element.querySelectorAll('[class*="navList"] > button')) separators.push(getComputedStyle(row).borderBottom);
    return {
      radius: style.borderRadius, background: style.backgroundColor, separators,
      fits: left >= 0 && right <= document.documentElement.clientWidth + 1 && element.clientWidth > 0
        && element.scrollWidth <= element.clientWidth + 1,
    };
  }));
  assert.equal(sections.length, expectedRows.length);
  const divider = sections[0].separators[0];
  assert.match(divider, /^1px solid /);
  assert.doesNotMatch(divider, /transparent|rgba\(0, 0, 0, 0\)/);
  for (const [index, section] of sections.entries()) {
    assert.equal(section.radius, "0px");
    assert.equal(section.background, "rgba(0, 0, 0, 0)");
    assert.ok(section.fits, "Settings section must fit horizontally: " + JSON.stringify(section));
    assert.deepEqual(section.separators, Array(expectedRows[index]).fill(divider));
  }
  return divider;
}

export const browserSettings = {
  id: "browser-settings",
  scope: "Real Electron settings renderer, chat browser preview and persisted browser download preferences.",
  coverage: ["default-on laboratory browser preview and reload persistence in both states", "single browser heading", "tab budget defaults and persistence", "styled download controls and zoom help",
    "keyboard toggle", "save, reload, invalid input and reset", "flat browser and vault sections with dividers in light, dark and narrow layouts"],
  limits: ["native directory chooser interaction", "actual downloads", "browser tool execution"],
  async run({ page, directory, reload, screenshot, step, waitUntil }) {
    const dialog = page.getByRole("dialog", { name: /^(Settings|设置)$/ });
    const browser = dialog.locator('[data-profile-section="browser"]');
    const downloads = browser.locator('[data-settings-id="browser.downloads"]');
    const tabs = browser.locator('[data-settings-id="browser.tabs"]');
    const location = downloads.getByRole("textbox", { name: /^(Download location|下载位置)$/ });
    const ask = downloads.getByRole("switch", { name: /Ask where|每次下载前/ });
    const save = downloads.getByRole("button", { name: /^(Save download settings|保存下载设置)$/ });
    const reset = downloads.getByRole("button", { name: /^(Use system default location|使用系统默认位置)$/ });
    const saved = downloads.getByRole("status").filter({ hasText: /Download settings saved|下载设置已保存/ });
    const open = async section => {
      if (!await dialog.isVisible()) await page.getByRole("button", { name: /^(Settings|设置)$/ }).click();
      await dialog.getByTestId("settings-" + section).click();
      if (section === "browser") {
        await waitUntil(() => location.isEnabled(), "desktop download preferences are available");
        await tabs.getByRole("spinbutton").first().waitFor();
      }
    };
    const setTheme = async theme => {
      await open("appearance");
      const radio = dialog.locator('[role="radio"][data-theme-id="' + theme + '"]');
      await radio.click();
      await page.waitForFunction(expected => document.documentElement.dataset.theme === expected
        && (!CSS.supports("selector(:active-view-transition)") || !document.documentElement.matches(":active-view-transition")), theme);
      assert.equal(await radio.getAttribute("aria-checked"), "true");
    };
    const assertBrowserSections = async () => {
      const headings = await browser.getByRole("heading", { level: 3 }).allTextContents();
      assert.equal(headings.length, 4);
      assert.match(headings[0], /^(Tabs and memory|标签页与内存)$/);
      assert.match(headings[1], /^(Download preferences|下载偏好)$/);
      assert.match(headings[2], /^(Page zoom|页面缩放)$/);
      assert.match(headings[3], /^(Browsing data|浏览数据)$/);
      assert.deepEqual(await browser.locator("kbd").allTextContents(), ["Ctrl", "+", "−", "0"]);
      assert.equal(await browser.getByText(/Ctrl\/Cmd/).isVisible(), true);
      // Six tab settings rows, three download rows, one zoom row and the navigation list.
      return assertSections(browser, [6, 3, 1, 8]);
    };
    const folder = join(directory, "browser-settings-downloads", "a separate test directory");
    await mkdir(folder, { recursive: true });

    await step("disable-default-laboratory-browser-preview", async () => {
      const lab = await openBrowserPreviewLab(page, waitUntil, true);
      await screenshot("browser-preview-default.png");
      await lab.togglePreview();
      await screenshot("browser-preview-off.png");
    });

    await step("restore-and-enable-laboratory-browser-preview", async () => {
      await reload();
      const lab = await openBrowserPreviewLab(page, waitUntil, false);
      await lab.togglePreview();
      await screenshot("browser-preview-on.png");
      await reload();
      await openBrowserPreviewLab(page, waitUntil, true);
    });

    let lightDivider;
    await step("browser-renders-one-page", async () => {
      await setTheme("light");
      await open("browser");
      assert.equal(await dialog.getByRole("heading", { name: /^(Browser|浏览器)$/ }).count(), 1);
      assert.equal(await dialog.getByRole("heading", { name: /^(Page zoom|页面缩放)$/ }).count(), 1);
      assert.equal(await downloads.getByRole("button", { name: /^(Browse…|浏览…)$/ }).isVisible(), true);
      lightDivider = await assertBrowserSections();
      const layout = await downloads.evaluate(section => {
        const input = section.querySelector("input");
        const style = getComputedStyle(input);
        return { width: section.getBoundingClientRect().width, max: parseFloat(style.getPropertyValue("--settings-content-max")),
          canvas: section.closest(".settings-embedded-section").getBoundingClientRect().width,
          border: style.borderTopWidth, height: input.getBoundingClientRect().height };
      });
      assert.ok(layout.width <= layout.max && Math.abs(layout.width - layout.canvas) < 1, JSON.stringify(layout));
      assert.ok(layout.border !== "0px" && layout.height >= 32, JSON.stringify(layout));
      await screenshot("browser-settings-light.png");
    });

    await step("tab-policy-defaults-save-reload", async () => {
      const values = () => tabs.getByRole("spinbutton").evaluateAll(inputs => inputs.map(input => input.valueAsNumber));
      assert.deepEqual(await values(), [20, 20, 5, 50]);
      assert.equal(await tabs.getByRole("switch").getAttribute("aria-checked"), "true");
      await tabs.getByRole("spinbutton").first().fill("12");
      await tabs.getByRole("button", { name: /Save tab settings|保存标签页设置/ }).click();
      await tabs.getByRole("status").waitFor();
      await reload();
      await open("browser");
      assert.deepEqual(await values(), [12, 20, 5, 50]);
    });

    await step("save-download-location-and-ask-switch", async () => {
      await location.fill(folder);
      await ask.focus();
      await page.keyboard.press("Space");
      assert.equal(await ask.getAttribute("aria-checked"), "true");
      await save.click();
      await saved.waitFor();
      await reload();
      await open("browser");
      assert.equal(await location.inputValue(), folder);
      assert.equal(await ask.getAttribute("aria-checked"), "true");
    });

    await step("reject-invalid-path-and-reset-directory", async () => {
      await location.fill("relative/invalid-directory");
      await save.click();
      await downloads.getByRole("alert").waitFor();
      assert.ok((await downloads.locator("#browser-download-effective").textContent()).includes(folder));
      await reset.click();
      await saved.waitFor();
      assert.equal(await location.inputValue(), "");
      assert.equal(await ask.getAttribute("aria-checked"), "true");
    });

    await step("dark-and-narrow-download-layout", async () => {
      await setTheme("dark");
      await open("browser");
      const darkDivider = await assertBrowserSections();
      assert.notEqual(darkDivider, lightDivider, "Dividers adapt to the active theme");
      await page.setViewportSize({ width: 640, height: 740 });
      assert.equal(await assertBrowserSections(), darkDivider);
      const geometry = await downloads.evaluate(section => {
        const { left, right } = section.getBoundingClientRect();
        return { left, right, clientWidth: document.documentElement.clientWidth, contentWidth: section.scrollWidth, width: section.clientWidth };
      });
      assert.ok(geometry.left >= 0 && geometry.right <= geometry.clientWidth + 1, JSON.stringify(geometry));
      assert.ok(geometry.contentWidth <= geometry.width + 1, JSON.stringify(geometry));
      await screenshot("browser-settings-dark-narrow.png");
    });

    await step("password-manager-settings-cards", async () => {
      await browser.getByRole("button", { name: /^(Password manager|密码管理器)$/ }).click();
      await dialog.getByRole("button", { name: /^(Manage passwords|管理密码)$/ }).click();
      const vault = dialog.locator('[data-profile-section="vault"]');
      await vault.getByRole("tab", { name: /^(Settings|设置)$/ }).click();
      await vault.locator('[data-settings-id="data.credentialVault"] summary').first().waitFor();
      await assertSections(vault, [4, 3]);
      await screenshot("browser-password-settings.png");
    });
  },
};
