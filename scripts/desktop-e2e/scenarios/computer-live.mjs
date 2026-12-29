import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { computerModelProfile } from '../../computer/profile.mjs';
import { validateLabAction } from '../../computer/lab-scope.mjs';
import { runComputerRealChat } from './computer-real.mjs';

const appName = 'PioraCuaLab';
const modelId = 'deepseek-flash';
const prompt = '只用 computer_control 操作 PioraCuaLab 这个本地测试窗口。第一步 observe，input.app 使用 PioraCuaLab。点击蓝色色块，在文本框中输入星河2026，依次点击 Check、Review、Finish。核对 Complete 后只回复画面中的六位数字。一次调用一个工具，每步使用最新 frameId。用户会在第一张截图后暂停再继续。若恢复后旧帧失效，先重新 observe 确认界面状态，再继续未完成的步骤。禁止切换窗口、执行代码、使用剪贴板或操作其他应用。';

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

async function prepare({ paths, env, report }) {
  check(process.env.PIORA_CUA_LIVE === '1' && process.platform === 'win32' && report.application === 'development',
    'Requires explicit PIORA_CUA_LIVE=1 and a Windows development desktop. Uses the paid official DeepSeek API.');
  const profile = await computerModelProfile();
  const config = JSON.parse(await readFile(profile.options.modelsPath, 'utf8')).providers?.deepseek;
  const model = config?.models?.find(candidate => candidate.id === modelId);
  check(model?.input?.includes('image') && config.api === 'openai-completions' &&
    new URL(config.baseUrl).origin === 'https://api.deepseek.com' && /^sk-[a-zA-Z0-9]+$/.test(config.apiKey),
  'Configure an official DeepSeek vision channel with deepseek-flash in Piora first.');
  // Rebuild an isolated allow-listed profile. No inherited endpoints, headers or other channels.
  env.PIORA_REAL_TEST_DEEPSEEK = config.apiKey;
  env.PIORA_DESKTOP_E2E_FIXED_SOURCE = '1';
  const isolated = { id: modelId, name: modelId, input: ['text', 'image'], reasoning: !!model.reasoning,
    contextWindow: model.contextWindow, maxTokens: model.maxTokens };
  await writeFile(join(paths.agent, 'models.json'), JSON.stringify({ providers: { deepseek: {
    baseUrl: 'https://api.deepseek.com', api: 'openai-completions', models: [isolated], apiKey: '$PIORA_REAL_TEST_DEEPSEEK',
  } } }));
  await writeFile(join(paths.agent, 'settings.json'), JSON.stringify({ packages: [], extensions: [], skills: [],
    retry: { enabled: false }, enabledModels: ['deepseek/' + modelId], defaultProvider: 'deepseek',
    defaultModel: modelId, defaultThinkingLevel: 'off' }));
  report.credentials = 'official DeepSeek key via environment';
}

async function connect({ page, origin, directory, waitUntil }) {
  // Extension settings need an active project. Keep setup separate so the
  // measured conversation starts with exactly one user submission.
  const cwd = join(directory, 'setup-workspace');
  await mkdir(cwd, { recursive: true });
  const id = await page.evaluate(async cwd => {
    const result = await fetch('/api/agent/new', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'ensure_session', cwd, provider: 'deepseek', modelId: 'deepseek-flash', permissionMode: 'ask' }),
    });
    return (await result.json()).sessionId;
  }, cwd);
  check(typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id), 'Unable to prepare an isolated project');
  await page.goto(origin + '/?session=' + id, { waitUntil: 'domcontentloaded' });
  await page.locator('textarea:visible').first().waitFor();
  await page.getByRole('button', { name: /^(设置|Settings)$/ }).click();
  const dialog = page.getByRole('dialog', { name: /^(设置|Settings)$/ });
  const select = dialog.getByRole('combobox', { name: /^(电脑控制后端|Computer control backend)$/ });
  if (!await select.isVisible()) await dialog.getByTestId('settings-extensions').click();
  await select.waitFor({ state: 'visible' });
  check(await select.inputValue() === 'native', 'Unexpected default backend');
  await dialog.getByRole('button', { name: /^(检查连接|Check connection)$/ }).click();
  await waitUntil(async () => page.evaluate(async () => {
    const state = await (await fetch('/api/computer')).json();
    return state.selected === 'native' && state.connected && !state.connecting;
  }), 'Native connection');
  await dialog.getByText(/^(已连接|Connected)$/).first().waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
}

async function inspectStep(page, output, digest) {
  const group = page.locator('.compact-process-toggle[aria-expanded="false"]:visible').last();
  const step = page.locator('[data-computer-step]:visible').last();
  await page.locator('.compact-process-toggle:visible, [data-computer-step]:visible').first().waitFor({ timeout: 30000 });
  if (!await step.isVisible() && await group.isVisible()) await group.click();
  const trigger = step.locator('.chat-disclosure-trigger').first();
  await trigger.waitFor({ timeout: 15000 });
  const img = step.locator('[data-tool-result-images] img').first();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.press('Enter');
  // The live inline image can be replaced by a deferred history URL while
  // the virtual row settles. Measure the same connected node we decoded.
  let captured = false;
  for (let attempt = 0; attempt < 3 && !captured; attempt++) {
    await img.waitFor({ state: 'visible', timeout: 20000 });
    const frame = await img.evaluate(async node => {
      const src = node.currentSrc;
      if (!src) return null;
      try { await node.decode(); }
      catch { if (!node.isConnected || node.currentSrc !== src) return null; throw new Error('Screenshot decode failed'); }
      if (!node.isConnected || node.currentSrc !== src) return null;
      const url = new URL(src);
      if (url.protocol !== 'data:' && (url.origin !== location.origin || !url.pathname.startsWith('/api/sessions/'))) {
        throw new Error('Unexpected image origin');
      }
      const response = await fetch(src);
      const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      if (!node.isConnected || node.currentSrc !== src) return null;
      return { width: node.naturalWidth, height: node.naturalHeight, hash: Array.from(new Uint8Array(hash)) };
    });
    if (!frame) continue;
    check(frame.width === 640 && frame.height === 420, 'Unexpected screenshot dimensions ' + frame.width + 'x' + frame.height);
    check(Buffer.from(frame.hash).equals(digest), 'Displayed screenshot differs from the saved tool result');
    try {
      await step.screenshot({ path: output, timeout: 15000 });
      captured = await img.evaluate(node => node.complete && node.naturalWidth === 640 && node.naturalHeight === 420);
    } catch (error) {
      if (!/not attached|detached/.test(error.message)) throw error;
    }
  }
  // Do not reopen the card if it collapsed while the message was saved.
  check(captured && await trigger.getAttribute('aria-expanded') === 'true', 'Expanded screenshot did not survive reconciliation');
  await trigger.press('Enter');
  await img.waitFor({ state: 'hidden', timeout: 5000 });
}

async function run(ctx) {
  const { page, step, screenshot, directory, signal } = ctx;
  const cwd = join(directory, 'empty-workspace');
  await mkdir(cwd);
  await step('connect-default-native', () => connect(ctx));
  const exe = join(directory, appName + '.exe');
  const events = join(directory, 'lab-events.log');
  const journal = () => existsSync(events) ? readFileSync(events, 'utf8').trim().split(/\s+/) : [];
  const receipt = String(randomInt(100000, 1000000));
  const appId = 'win:' + createHash('sha256').update(exe.toUpperCase()).digest('hex').toUpperCase();
  const strip = page.getByTestId('computer-activity');
  const toggle = strip.getByTestId('computer-pause');
  const { default: koffi } = await import('koffi');
  const dll = koffi.load('user32.dll');
  const find = dll.func('uintptr_t __stdcall FindWindowW(str16, str16)');
  const pidOf = dll.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)');
  const activate = dll.func('bool __stdcall SetForegroundWindow(uintptr_t)');
  let child, hwnd, digest, paused = false;
  function assertTarget() {
    const pid = [0];
    pidOf(hwnd, pid);
    check(child && child.exitCode === null && child.signalCode === null && pid[0] === child.pid, 'Lost test window');
  }
  try {
    execFileSync(join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/nologo', '/target:winexe', '/codepage:65001', '/out:' + exe, resolve(import.meta.dirname, '../../computer/CuaLab.cs')],
      { windowsHide: true, timeout: 30000 });
    const report = await runComputerRealChat(ctx, {
      label: 'live', backend: 'native', cwd, appName, appId, prompt, expectedText: receipt,
      operations: ['observe', 'click', 'type'],
      verifyMessages(messages) {
        const result = messages.findLast(m => m.role === 'toolResult' && m.content.some(block => block.type === 'image'));
        const image = result?.content.find(block => block.type === 'image');
        const data = image?.data ?? image?.source?.data;
        check(typeof data === 'string' && data.length > 0, 'Missing final frame in the saved conversation');
        digest = createHash('sha256').update(Buffer.from(data, 'base64')).digest();
      },
      validateAction: async ({ operation, input = {} }) => {
        validateLabAction(operation, input, hwnd?.toString());
        if (!child) {
          child = spawn(exe, [events, receipt], { stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot } });
          await once(child, 'spawn');
          await ctx.waitUntil(() => journal().includes('ready'), 'isolated lab');
          hwnd = find(null, appName);
        }
        assertTarget();
        return true;
      },
      afterApproval: async kind => {
        assertTarget();
        activate(hwnd);
        if (kind !== 'application' || paused) return;
        await page.locator('[data-testid="computer-activity"][data-phase="waiting"]').waitFor({ timeout: 20000 });
        check((await strip.innerText()).includes(appName), 'Missing consented application name');
        await toggle.click();
        await page.locator('[data-testid="computer-activity"][data-phase="paused"]').waitFor();
        await screenshot('paused.png');
        await delay(750, undefined, { signal });
        check(journal().join() === 'ready', 'Lab changed while paused');
        paused = true;
        await toggle.click();
        await page.locator('[data-testid="computer-activity"][data-phase="paused"]').waitFor({ state: 'hidden' });
      },
    });
    await step('check-events-and-release', async () => {
      check(paused && report.actions.filter(a => a.ok && a.operation === 'observe').length >= 2, 'Fresh observation missing');
      check(journal().join() === 'ready,tile,text,review,finished', 'Unexpected lab events');
      await strip.waitFor({ state: 'hidden' });
      await page.getByText(receipt, { exact: true }).first().waitFor({ timeout: 15000 });
      await screenshot('completed.png');
    });
    const checkTurnSummary = async () => {
      // Thinking and final text can be separate rows with the same message index.
      const summaries = page.locator('[data-computer-stats]');
      await summaries.first().waitFor({ state: 'visible', timeout: 15000 });
      check(await summaries.count() === 1, 'Expected one computer summary on the final reply');
    };
    await step('inspect-screenshot-in-chat', async () => {
      await checkTurnSummary();
      await inspectStep(page, join(directory, 'step-live.png'), digest);
    });
    await step('inspect-screenshot-after-reload', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByText(receipt, { exact: true }).first().waitFor({ timeout: 30000 });
      await checkTurnSummary();
      await inspectStep(page, join(directory, 'step-history.png'), digest);
      check(!await strip.isVisible(), 'Desktop control leaked into history');
    });
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    if (existsSync(exe) && (await lstat(exe)).isFile()) await unlink(exe);
  }
}

export const computerLive = {
  id: 'computer-live', mode: 'real-provider', scope: 'Native control in a real DeepSeek desktop conversation',
  coverage: ['fresh profile', 'official DeepSeek', 'per-tool approval', 'pause and continue', 'lab event journal',
    'screen-only receipt', 'live and reloaded screenshot integrity'],
  limits: ['DSH', 'third-party applications', 'emergency stop button', 'packaged desktop'], prepare, run,
};
