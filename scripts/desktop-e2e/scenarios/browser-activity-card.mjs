import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { openBrowserPreviewLab } from './browser-settings.mjs';

const provider = 'desktop-preview-fixture';
const modelId = 'browser-activity-card';
const prompt = 'Check the pottery classes in the local studio fixture.';
const titlePrompt = 'Name this session briefly. Marker PIORA_PREVIEW_TITLE.';
const answer = 'Saturday only. Two seats remain.';
const studio = `<!doctype html><title>River Studio</title>
<style>
  body { margin: 0; background: #f5f2ec; font: 18px system-ui; color: #282038 }
  header { background: #653ec1; color: white; padding: 34px; font-size: 32px }
  main { padding: 24px }
  button { padding: 10px 18px; border-radius: 12px; border: 1px solid #653ec1; background: white; font: inherit }
</style>
<header>River Studio</header>
<main>
  <h1>Pottery classes</h1>
  <button onclick="document.getElementById('results').textContent = 'Saturday only, two seats remain'">Saturday</button>
  <button id="stale" onclick="document.getElementById('results').textContent = 'All classes'; fetch('/reset')">Clear filter</button>
  <p id="results" role="status">All classes</p>
</main>`;

function reply(response, action, content, index) {
  const message = { role: 'assistant', ...(action ? { tool_calls: [{
    index: 0, id: 'studio-' + index, type: 'function', function: { name: 'browser', arguments: JSON.stringify(action) },
  }] } : { content }) };
  const base = { id: 'studio-fixture', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: modelId };
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  for (const [delta, finish_reason] of [[message, null], [{}, action ? 'tool_calls' : 'stop']]) {
    response.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

async function prepareFixture({ paths, registerCleanup, report }) {
  const evidence = report.fixture = {
    provider, modelId, calls: [], errors: [], navigations: 0, resets: 0, toolPermission: 'full in isolated test profile',
  };
  const fixture = { evidence };
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/studio') {
        evidence.navigations++;
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(studio);
      }
      if (req.url === '/reset') evidence.resets++;
      if (!req.url.startsWith('/v1/')) return res.writeHead(404).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString());
      const turn = messages.slice(messages.findLastIndex(message => message.role === 'user'));
      const user = JSON.stringify(turn[0]?.content ?? '');
      if (!user.includes(prompt) || user.includes(titlePrompt) || !tools?.some(tool => tool.function?.name === 'browser')) {
        return reply(res, null, 'Pottery classes');
      }
      const results = turn.filter(message => message.role === 'tool');
      const last = JSON.stringify(results.at(-1)?.content ?? '');
      assert.doesNotMatch(JSON.stringify(turn), /data:image\/|image_url/, 'No UI frames in model requests');
      assert.equal(results.length, evidence.calls.length, 'Unexpected extra model request');
      switch (results.length) {
        case 0:
          evidence.calls.push('open');
          return reply(res, { action: 'open', url: fixture.url }, null, 0);
        case 1:
          assert.match(last, /River Studio/);
          // Simulate a model reasoning over the old page while the user takes control.
          // The response is released by the UI test, never by a timing assumption.
          fixture.releaseClick = () => {
            assert.ok(!res.destroyed, 'Esc must not abort the prompt');
            evidence.calls.push('click');
            reply(res, { action: 'click', selector: '#stale' }, null, 1);
          };
          return;
        case 2:
          assert.match(last, /take a fresh snapshot/i, 'A pre-handoff action must be discarded');
          evidence.calls.push('snapshot');
          return reply(res, { action: 'snapshot' }, null, 2);
        case 3:
          assert.match(last, /Saturday only, two seats remain/, 'The model read the user-selected filter');
          evidence.calls.push('answer');
          return reply(res, null, answer);
        default:
          assert.fail('Unexpected extra browser step');
      }
    } catch (error) {
      evidence.errors.push(error.message);
      if (!res.headersSent) res.writeHead(500);
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  registerCleanup(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  fixture.url = origin + '/studio';
  const json = (name, value) => writeFile(join(paths.agent, name), JSON.stringify(value));
  await json('models.json', { providers: { [provider]: {
    api: 'openai-completions', baseUrl: origin + '/v1', apiKey: 'local-test-only',
    models: [{ id: modelId, name: 'Studio preview fixture', reasoning: false, input: ['text'], contextWindow: 128000,
      maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } });
  const settings = JSON.parse(await readFile(join(paths.agent, 'settings.json'), 'utf8'));
  await json('settings.json', { ...settings, enabledModels: [provider + '/' + modelId] });
  await mkdir(join(paths.agent, 'piora/tool-permissions'), { recursive: true });
  await json('piora/tool-permissions/default.json', { schemaVersion: 2, mode: 'full', revision: 1 });
  await json('piora/browser.json', { mode: 'builtin' });
  return fixture;
}

// A decoded but blank or unrelated native capture must not count as a preview.
async function checkFrame(locator, waitUntil, minWidth = 1) {
  const frame = locator.locator('img[data-browser-preview-frame]');
  await frame.waitFor();
  return waitUntil(() => frame.evaluateAll(([img], width) => {
    if (!img?.complete || img.naturalWidth < width) return false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0, 32, 32);
    const [r, g, b] = context.getImageData(24, 1, 1, 1).data;
    return Math.abs(r - 101) < 24 && Math.abs(g - 62) < 24 && Math.abs(b - 193) < 24
      && { width: img.naturalWidth, height: img.naturalHeight };
  }, minWidth), 'decoded River Studio purple header at least ' + minWidth + 'px wide');
}

let fixture;
export const browserActivityCard = {
  id: 'browser-activity-card',
  mode: 'local-model-fixture',
  scope: 'Windows Electron chat, native browser and SDK with a scripted loopback model and website',
  coverage: ['browser preview enabled by default in Laboratory', 'passive preview without opening the panel', 'read-only zoom and Escape', 'same-tab takeover and manual filtering',
    'blocked stale click and new snapshot after return', 'one text-only summary after completion and reload'],
  limits: ['external providers and websites', 'background Playwright', 'login and approval flows', 'published installers', 'other platforms'],
  async prepare(context) { fixture = await prepareFixture(context); },
  async run({ page, getBrowser, step, waitUntil, screenshot, directory, reload }) {
    const { evidence, url } = fixture;
    const send = page.getByRole('button', { name: /^(Send|发送)$/ });
    const card = page.locator('[data-browser-preview]');
    const dialog = page.locator('[data-browser-preview-dialog]');
    const address = page.getByRole('combobox', { name: /^(Address|地址)$/ });
    const nativePages = () => getBrowser().contexts().flatMap(context => context.pages()).filter(tab => tab.url() === url);
    const assertPassive = async () => {
      assert.equal(await address.isVisible(), false, 'No automatic reveal');
      assert.equal(await page.locator('[data-native-browser]:visible,[data-browser-home]:visible').count(), 0);
      assert.equal(evidence.navigations, 1);
      assert.equal(nativePages().length, 1);
    };
    const assertSummary = async () => {
      await page.locator('[data-browser-preview="history"] [data-browser-preview-steps]').waitFor();
      assert.equal(await card.count(), 1);
      assert.equal(await card.locator('img,[data-browser-preview-take],[data-browser-preview-return]').count(), 0);
      assert.match(await card.innerText(), /浏览结束|Browsing ended|Finished browsing|Browsing complete/i);
    };
    let site;
    await step('verify-default-browser-preview-in-laboratory', async () => {
      const lab = await openBrowserPreviewLab(page, waitUntil, true);
      await lab.settings.getByRole('button', { name: /^(返回 Piora|Back to Piora)$/ }).click();
      await lab.settings.waitFor({ state: 'hidden' });
    });
    await step('prepare-isolated-event-stream', async () => {
      // Compile the SSE route before the real send to avoid racing its connection deadline.
      await page.evaluate(async ({ cwd, provider, modelId, titlePrompt }) => {
        localStorage.setItem('piora-session-title-prompt-v1', titlePrompt);
        const response = await fetch('/api/agent/new', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'ensure_session', cwd, provider, modelId }), signal: AbortSignal.timeout(180_000) });
        if (!response.ok) throw new Error('Warmup failed ' + response.status);
        const { sessionId } = await response.json();
        const stream = new EventSource('/api/agent/' + sessionId + '/events?transport=delta');
        try {
          await new Promise((resolve, reject) => {
            stream.onmessage = event => JSON.parse(event.data).type === 'connected' ? resolve() : reject(new Error('Missing handshake'));
            stream.onerror = () => reject(new Error('Warmup event stream failed'));
          });
        } finally { stream.close(); }
      }, { cwd: directory, provider, modelId, titlePrompt });
      assert.deepEqual(evidence.calls, []);
    });
    await step('preview-original-page-with-panel-closed', async () => {
      await page.locator('textarea:visible').first().fill(prompt);
      await send.click();
      await waitUntil(() => {
        assert.deepEqual(evidence.errors, []);
        return fixture.releaseClick;
      }, 'model waiting after opening River Studio');
      evidence.small = await checkFrame(card, waitUntil);
      await assertPassive();
      [site] = nativePages();
      evidence.sessionId = await card.evaluate(element => element.closest('[data-chat-surface]').dataset.sessionId);
      assert.ok(evidence.sessionId);
      await card.screenshot({ path: join(directory, 'preview-card.png'), animations: 'disabled' });
      await screenshot('preview-small.png');
    });
    await step('zoom-read-only-and-escape', async () => {
      const thumbnail = card.locator('[data-browser-preview-expand]');
      const smallBounds = await thumbnail.boundingBox();
      await thumbnail.click();
      // The initial zoom uses the decoded thumbnail until a larger capture arrives.
      evidence.large = await checkFrame(dialog, waitUntil, evidence.small.width + 1);
      await dialog.locator('img').evaluate(async img => {
        await Promise.all(img.closest('button').getAnimations().map(animation => animation.finished));
      });
      const largeBounds = await dialog.locator('img').boundingBox();
      assert.ok(largeBounds.width > smallBounds.width);
      const center = await page.evaluate(() => innerWidth / 2);
      assert.ok(Math.abs(largeBounds.x + largeBounds.width / 2 - center) < 2);
      await assertPassive();
      await screenshot('preview-large.png');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await assertPassive();
      assert.deepEqual(evidence.calls, ['open']);
    });
    await step('take-control-and-filter-same-native-tab', async () => {
      await card.locator('[data-browser-preview-take]').click();
      await page.locator('[data-browser-preview="human"]').waitFor();
      await page.locator('[data-browser-preview-owner] [data-preview-return]').waitFor();
      await address.waitFor();
      const state = await page.evaluate(() => window.piDesktop.browser.getState());
      assert.equal(state.sessionId, evidence.sessionId);
      assert.equal(state.url, url);
      assert.equal(state.tabs.length, 1);
      assert.equal(nativePages()[0], site);
      assert.equal(await card.locator('img[data-browser-preview-frame]').count(), 0);
      await site.getByRole('button', { name: 'Saturday' }).click();
      await site.getByRole('status').filter({ hasText: 'Saturday only, two seats remain' }).waitFor();
      // The renderer screenshot cannot contain the native guest WebContentsView.
      await site.screenshot({ path: join(directory, 'preview-native.png'), animations: 'disabled' });
      await screenshot('preview-human.png');
    });
    await step('hold-stale-click-until-return', async () => {
      fixture.releaseClick();
      await waitUntil(async () => {
        assert.deepEqual(evidence.errors, []);
        assert.deepEqual(evidence.calls, ['open', 'click']);
        return page.evaluate(async id => {
          const response = await fetch('/api/agent/' + id, { cache: 'no-store' });
          const { state } = await response.json();
          return state?.activeTools?.some(tool => tool.id === 'studio-1' && tool.name === 'browser');
        }, evidence.sessionId);
      }, 'SDK browser click waiting for control to be returned');
      assert.equal(await card.getAttribute('data-browser-preview'), 'human');
      assert.equal(evidence.resets, 0);
      await page.locator('[data-browser-preview-owner] [data-preview-return]').click();
    });
    await step('recheck-and-summarize', async () => {
      await waitUntil(async () => {
        assert.deepEqual(evidence.errors, []);
        return await page.getByText(answer, { exact: true }).isVisible() && await send.isVisible();
      }, 'final response based on the fresh snapshot');
      assert.deepEqual(evidence.calls, ['open', 'click', 'snapshot', 'answer']);
      assert.equal(evidence.navigations, 1);
      assert.equal(evidence.resets, 0);
      await assertSummary();
      await screenshot('preview-complete.png');
    });
    await step('reload-text-only-history', async () => {
      await reload();
      await page.getByText(answer, { exact: true }).waitFor();
      await assertSummary();
      assert.deepEqual(evidence.calls, ['open', 'click', 'snapshot', 'answer']);
      assert.equal(evidence.navigations, 1);
      assert.equal(evidence.resets, 0);
    });
  },
};
