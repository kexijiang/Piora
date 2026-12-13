import assert from 'node:assert/strict';

export const settingsTheme = {
  id: 'settings-theme',
  scope: 'real Electron development window; theme UI and reload persistence',
  coverage: ['actual settings navigation and radio clicks', 'rendered theme and localStorage agreement', 'reload persistence', 'glacier parallax and character pixel motion with a quiet reading area', 'whale-tide canvas continuity without video', 'motion toggle and reduced motion', 'uncaught renderer errors'],
  limits: ['model calls and chat sending', 'native system dialogs', 'packaged builds and updates', 'visual design acceptance'],
  async run({ page, reload, screenshot, step, waitUntil }) {
    const settingsButton = page.getByRole('button', { name: /^(Settings|设置)$/ });
    const settingsDialog = page.getByRole('dialog', { name: /^(Settings|设置)$/ });
    const appearanceButton = settingsDialog.getByRole('button', { name: /^(Appearance & Language|外观与界面)$/ });
    const darkRadio = settingsDialog.locator('[role="radio"][data-theme-id="dark"]');
    async function openAppearance() {
      await settingsButton.click();
      await appearanceButton.click();
      await darkRadio.waitFor();
      return settingsDialog;
    }
    async function warmAppearancePreview() {
      // The hidden Font tab mounts two lazy Markdown chunks. Its copy button
      // appears only when the real code block has replaced the fallback.
      const preview = settingsDialog.locator('.font-reading-preview .markdown-code-action');
      let visit = { settings: false, appearance: false };
      const resetVisit = frame => {
        if (frame === page.mainFrame()) visit = { settings: false, appearance: false };
      };
      page.on('framenavigated', resetVisit);
      try {
        await waitUntil(async () => {
          const current = visit;
          if (!current.settings && await settingsButton.isVisible()) {
            current.settings = true;
            await settingsButton.click();
          }
          if (!current.appearance && await appearanceButton.isVisible()) {
            current.appearance = true;
            await appearanceButton.click();
          }
          return current.appearance && await preview.count() > 0 && current === visit;
        }, 'appearance font preview to render its code block');
      } finally {
        page.off('framenavigated', resetVisit);
      }
      // Start the measured steps in a fresh document after cold compilation.
      await reload();
    }
    const waitForThemeTransition = () => page.waitForFunction(() =>
      !CSS.supports('selector(:active-view-transition)') || !document.documentElement.matches(':active-view-transition'));
    async function assertTheme(theme) {
      await waitUntil(() => page.evaluate(expected => document.documentElement.dataset.theme === expected, theme), `rendered ${theme} theme`);
      // This only reads the persisted setting. The scenario never writes theme state through evaluate/API.
      const saved = await page.evaluate(() => localStorage.getItem('pi-theme:v1'));
      assert.ok(saved, 'Theme preference must be persisted');
      assert.equal(JSON.parse(saved).theme, theme);
    }
    const wallpaperStyle = selector => page.evaluate(selector => {
      const style = getComputedStyle(document.querySelector(selector), '::before');
      const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
      return { name: style.animationName, state: style.animationPlayState, x: matrix.m41, y: matrix.m42, scale: matrix.m11 };
    }, selector);
    async function assertGlacierDrift(selector) {
      const initial = await waitUntil(async () => {
        const style = await wallpaperStyle(selector);
        return style.name === 'app-background-drift' && style.state === 'running' && style;
      }, `running wallpaper animation on ${selector}`);
      const moved = await waitUntil(async () => {
        const style = await wallpaperStyle(selector);
        return Math.hypot(style.x - initial.x, style.y - initial.y) > 2 && style;
      }, `wallpaper moves without pointer input on ${selector}`);
      assert.ok(Math.abs(moved.x) <= 8.1 && Math.abs(moved.y) <= 5.1, JSON.stringify(moved));
      assert.ok(moved.scale >= 1.034 && moved.scale <= 1.046, JSON.stringify(moved));
    }
    const assertStaticWallpaper = selector => waitUntil(async () => (await wallpaperStyle(selector)).name === 'none', `still wallpaper on ${selector}`);
    const characterScene = page.locator('.character-background-motion');
    function readCharacterFrame(canvas) {
      // Read a rendered frame before the browser clears the WebGL back buffer.
      return canvas.evaluate(element => new Promise(resolve => {
        const three = element.hasAttribute('data-three-wallpaper');
        const gl = element.getContext(three ? 'webgl2' : 'webgl');
        if (!gl || gl.isContextLost()) { resolve(null); return; }
        const tile = (x, y) => {
          const size = 32;
          const pixels = new Uint8Array(size * size * 4);
          gl.readPixels(Math.round(gl.drawingBufferWidth * x - size / 2),
            Math.round(gl.drawingBufferHeight * (1 - y) - size / 2), size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return Array.from(pixels.filter((_, index) => index % 4 !== 3));
        };
        let attempts = 0;
        function sample() {
          const scenery = tile(0.18, 0.22);
          if (scenery.some(color => color > 0)) resolve({ three, scenery, character: tile(0.76, 0.23) });
          else if (++attempts < 4) requestAnimationFrame(sample);
          else resolve(null);
        }
        requestAnimationFrame(sample);
      }));
    }
    async function assertCharacterMotion(host, preset) {
      const canvas = page.locator(`${host} > .character-background-motion[data-character-background="${preset}"]`);
      await canvas.waitFor({ state: 'visible' });
      await assertStaticWallpaper(host);
      const first = await waitUntil(() => readCharacterFrame(canvas), `rendered character frame in ${host}`);
      await waitUntil(async () => {
        const next = await readCharacterFrame(canvas);
        if (!next) return false;
        if (next.three) {
          const meanSceneryDelta = next.scenery.reduce((sum, color, index) =>
            sum + Math.abs(color - first.scenery[index]), 0) / next.scenery.length;
          assert.ok(meanSceneryDelta < 4, `Background effects must remain subtle in the reading area (${meanSceneryDelta})`);
        } else {
          assert.deepEqual(next.scenery, first.scenery, 'The scenery must stay in place during the character animation');
        }
        return next.character.filter((color, index) => Math.abs(color - first.character[index]) > 6).length > 100;
      }, `character pixels move without pointer input in ${host}`);
      assert.equal(await characterScene.count(), 1);
    }
    await step('warm-appearance-preview', warmAppearancePreview);
    let dialog;
    await step('open-settings', async () => { dialog = await openAppearance(); });
    await step('theme-dark', async () => {
      const radio = dialog.locator('[role="radio"][data-theme-id="dark"]');
      await radio.click(); await assertTheme('dark'); assert.equal(await radio.getAttribute('aria-checked'), 'true');
      await waitForThemeTransition();
      await screenshot('dark.png');
    });
    await step('reload-dark', async () => {
      await reload(); await assertTheme('dark'); dialog = await openAppearance();
      assert.equal(await dialog.locator('[role="radio"][data-theme-id="dark"]').getAttribute('aria-checked'), 'true');
    });
    await step('theme-light', async () => {
      await dialog.locator('[role="radio"][data-theme-id="light"]').click(); await assertTheme('light');
      await waitForThemeTransition();
    });
    await step('reload-light', async () => {
      await reload(); await assertTheme('light'); dialog = await openAppearance();
      assert.equal(await dialog.locator('[role="radio"][data-theme-id="light"]').getAttribute('aria-checked'), 'true');
      await screenshot('light-restored.png');
    });
    const still = () => dialog.locator('[data-appearance-look="nordic"]');
    const motion = () => dialog.locator('[data-appearance-look="glacier-motion"]');
    const scene = page.locator('.glacier-background-motion');
    const closeSettings = () => dialog.getByRole('button', { name: /^(Back to Piora|返回 Piora)$/ }).click();
    const backgrounds = () => dialog.getByRole('tab', { name: /^(Background|背景)$/ });
    const colors = () => dialog.getByRole('tab', { name: /^(Theme & colors|主题与配色)$/i });
    const toggle = () => dialog.getByRole('checkbox', { name: /^(Background motion|背景微动|Character animation|角色动画)$/ });
    const assertPreset = preset => waitUntil(() => page.evaluate(preset => document.documentElement.dataset.appBackgroundPreset === preset, preset), `selected ${preset} background`);
    await step('glacier-parallax', async () => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await motion().click();
      await assertPreset('nordic-ice-motion');
      assert.equal(await motion().getAttribute('aria-checked'), 'true');
      assert.equal(await still().getAttribute('aria-checked'), 'false');
      await assertGlacierDrift('.settings-backdrop');
      await closeSettings();
      await scene.waitFor({ state: 'visible' });
      await assertGlacierDrift('body');
      await page.mouse.move(32, 140);
      await page.waitForFunction(() => {
        const offset = selector => new DOMMatrixReadOnly(getComputedStyle(document.querySelector(selector)).transform).m41;
        return offset('.glacier-facets-front') < offset('.glacier-facets-middle') - 4;
      });
      await screenshot('glacier-motion.png');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await scene.waitFor({ state: 'hidden' });
      await assertStaticWallpaper('body');
      assert.match(await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage), /nordic-ice\.webp/);
    });
    await step('glacier-motion-preference', async () => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await reload();
      await scene.waitFor({ state: 'visible' });
      dialog = await openAppearance();
      assert.equal(await motion().getAttribute('aria-checked'), 'true');
      await backgrounds().click();
      await toggle().uncheck();
      await reload();
      dialog = await openAppearance();
      assert.equal(await motion().getAttribute('aria-checked'), 'true');
      await backgrounds().click();
      assert.equal(await toggle().isChecked(), false);
      assert.equal(await scene.count(), 0);
      await assertStaticWallpaper('.settings-backdrop');
      await dialog.locator('[data-background-preset="nordic-ice-motion"]').waitFor();
      await dialog.locator('[data-background-preset="nordic-ice"]').waitFor();
      await toggle().check();
      await colors().click();
      await still().click();
      await assertPreset('nordic-ice');
      assert.equal(await still().getAttribute('aria-checked'), 'true');
      assert.equal(await motion().getAttribute('aria-checked'), 'false');
      await assertStaticWallpaper('.settings-backdrop');
      await closeSettings();
      assert.equal(await scene.count(), 0);
      await assertStaticWallpaper('body');
    });
    await step('character-wallpaper-motion', async () => {
      dialog = await openAppearance();
      const look = preset => dialog.locator(`[data-appearance-look="${preset}"]`);
      for (const preset of ['character-gpt-ivory', 'character-whale-abyss']) {
        await look(preset).click();
        await assertTheme(preset);
        await assertPreset(preset);
        assert.equal(await look(preset).getAttribute('aria-pressed'), 'true');
        await assertCharacterMotion('.settings-backdrop', preset);
        assert.equal(await page.locator('video.character-background-performance').count(), 0);
      }
      await closeSettings();
      await assertCharacterMotion('body', 'character-whale-abyss');
      await screenshot('character-motion.png');
      await reload();
      await assertPreset('character-whale-abyss');
      await assertCharacterMotion('body', 'character-whale-abyss');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await characterScene.waitFor({ state: 'detached' });
      await assertStaticWallpaper('body');
      assert.match(await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage), /whale-abyss\.webp/);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      dialog = await openAppearance();
      await backgrounds().click();
      assert.ok(await toggle().isChecked());
      await toggle().uncheck();
      await characterScene.waitFor({ state: 'detached' });
      await assertStaticWallpaper('.settings-backdrop');
      await reload();
      await assertPreset('character-whale-abyss');
      await assertStaticWallpaper('body');
      dialog = await openAppearance();
      await backgrounds().click();
      assert.equal(await toggle().isChecked(), false);
      assert.equal(await characterScene.count(), 0);
      await toggle().check();
      await assertCharacterMotion('.settings-backdrop', 'character-whale-abyss');
    });
    await step('whale-tide-background', async () => {
      const preset = 'character-whale-tide';
      await colors().click();
      await dialog.locator('[data-appearance-look="character-whale-tide"]').click();
      await assertTheme(preset);
      await backgrounds().click();
      assert.equal(await toggle().isChecked(), true);
      await assertCharacterMotion('.settings-backdrop', preset);
      const film = page.locator('video.character-background-performance');
      assert.equal(await film.count(), 0);
      await closeSettings();
      await reload();
      await assertPreset(preset);
      await assertCharacterMotion('body', preset);
      const original = await characterScene.elementHandle();
      dialog = await openAppearance();
      await assertCharacterMotion('.settings-backdrop', preset);
      assert.ok(await characterScene.evaluate((canvas, first) => canvas === first, original));
      await closeSettings();
      await assertCharacterMotion('body', preset);
      assert.ok(await characterScene.evaluate((canvas, first) => canvas === first, original));
      await original.dispose();
      assert.equal(await film.count(), 0);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await characterScene.waitFor({ state: 'detached' });
      await assertStaticWallpaper('body');
      assert.match(await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage), /whale-tide\.webp/);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await assertCharacterMotion('body', preset);
      assert.equal(await film.count(), 0);
    });
  },
};
