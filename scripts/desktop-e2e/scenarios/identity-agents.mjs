import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { prepareSubagentModel } from '../subagent-model-fixture.mjs';

// Restrict native actions to the one main window owned by this test's Electron listener.
async function trayWindow(port, action, handle = '0') {
  assert.ok(Number.isInteger(port) && port > 1024);
  assert.match(handle, /^\d+$/);
  assert.ok(['find', 'close', 'hidden', 'visible'].includes(action));
  const script = `
    $ErrorActionPreference = "Stop"
    $listener = @(Get-NetTCPConnection -State Listen -LocalPort ${port})
    if ($listener.Count -ne 1) { throw 'Expected one debug listener' }
    $owner = Get-Process -Id $listener[0].OwningProcess
    if (!$env:PIORA_IDENTITY_TEST_WINDOW_EXE -or $owner.Path -ne $env:PIORA_IDENTITY_TEST_WINDOW_EXE) { throw 'Unexpected test window executable' }
    if ('${action}' -eq 'find') { if (!$owner.MainWindowHandle) { throw 'Missing main window' };Write-Output $owner.MainWindowHandle.ToInt64();exit }
    Add-Type -TypeDefinition @'
    using System;
    using System.Runtime.InteropServices;
    public static class TestWindow {
      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
      [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wparam, IntPtr lparam);
    }
'@
    $hwnd = [IntPtr]::new([long]'${handle}')
    [uint32]$windowPid = 0
    [void][TestWindow]::GetWindowThreadProcessId($hwnd, [ref]$windowPid)
    if (!$windowPid -or $windowPid -ne $owner.Id) { throw 'Test window ownership changed' }
    switch ('${action}') {
      'close' { if (![TestWindow]::PostMessage($hwnd, 16, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Close failed' } }
      'hidden' { if ([TestWindow]::IsWindowVisible($hwnd)) { throw 'Window is still visible' } }
      'visible' {
        for ($i = 0; $i -lt 50; $i++) {
          if ([TestWindow]::IsWindowVisible($hwnd)) { exit }
          Start-Sleep -Milliseconds 100
        }
        throw 'Window was not restored'
      }
    }`;
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, PIORA_IDENTITY_TEST_WINDOW_EXE: windowExecutable }, windowsHide: true, timeout: 25_000 });
  return result.stdout.trim();
}

let fixture, release, reopen, windowExecutable;
let finishModelProbe;
const modelProbes = ['核对第一次选用的模型', '核对生成时的模型', '核对下一轮的模型'];
const summary = '已完成两项复核。建议保留撤销入口，再检查小屏布局与键盘焦点。';
const initial = '我会先列出风险，再给出具体建议。';
const task = '请找同伴一起审查这份界面设计';
// Input prediction may quote these prompts in a JSON transcript.
const isHelper = request => /^CHECK_LAYOUT_[01]$/.test(request.task);
async function persistedAnswers(root) {
  let count = 0;
  for (const name of await readdir(root, { recursive: true })) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = await readFile(join(root, name), 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.includes(summary)) continue;
      const item = JSON.parse(line);
      if (item.message?.role === 'assistant' && item.message.content.some(c => c.type === 'text' && c.text === summary)) count++;
    }
  }
  return count;
}
async function prepare(context) {
  context.env.PIORA_DESKTOP_E2E_FIXED_SOURCE = "1";
  context.env.PIORA_ROOMS_ROOT = join(context.directory, 'rooms');
  await mkdir(join(context.directory, 'Example'));
  const { paths } = context;
  assert.equal(context.env.PIORA_DESKTOP_DEV_USER_DATA, paths.profile);
  const packaged = context.report.application === 'packaged';
  if (packaged) {
    assert.equal(context.env.PIORA_COMPANION_UI_TEST, '1');
    assert.equal(context.env.PIORA_COMPANION_UI_TEST_USER_DATA, paths.profile);
    assert.ok(context.report.executable);
  }
  windowExecutable = await realpath(packaged ? context.report.executable
    : join(paths.electronDist ?? join(process.cwd(), 'node_modules/electron/dist'), 'electron.exe'));
  // Relaunch into the same isolated single-instance profile, so Electron
  // itself restores both the window and its render surface. The second
  // process has no access to the first process's authenticated dev server.
  reopen = async () => promisify(execFile)(windowExecutable, packaged ? [] : [join(process.cwd(), 'desktop')], {
    env: packaged ? context.env : { ...context.env, PI_DESKTOP_DEV_SERVER_URL: `http://127.0.0.1:${paths.port}/`, PI_DESKTOP_TOKEN: randomUUID() },
    windowsHide: true, timeout: 30_000,
  });
  fixture = await prepareSubagentModel(context);
  const gate = new Promise(resolve => { release = resolve; });
  context.registerCleanup(release);
  const modelGate = new Promise(resolve => { finishModelProbe = resolve; });
  context.registerCleanup(finishModelProbe);
  fixture.final = 0;
  fixture.reply = async (request, messages) => {
    if (request.systemPrompt.includes('exact contiguous quote from assistantText')) return { text: '{"groups":[]}' };
    if (request.tools.length && modelProbes.includes(request.task)) {
      if (request.task === modelProbes[1]) await modelGate;
      return { text: request.task + '完成' };
    }
    if (request.systemPrompt.includes('fast message router')) {
      const { members } = JSON.parse(request.task);
      return { text: JSON.stringify({ mode: 'direct', memberIds: [members[0].memberId], reason: '由阿码归纳检查结果' }) };
    }
    if (isHelper(request)) {
      await gate;
      return { text: '检查完成，建议保留撤销入口，长标题允许在窄屏换行。' };
    }
    if (request.task.includes(task) && request.tools.length) {
      if (messages.at(-1)?.role === 'user') {
        const name = request.systemPrompt.match(/@[^@ \n]{1,45}-[a-f0-9]{8}/)?.[0];
        assert.ok(name, 'expected a collaborator outside the chat');
        return { calls: [name, 'expert:无障碍体验'].map((subagent_type, i) => ({ name: 'Agent',
          args: { subagent_type, prompt: 'CHECK_LAYOUT_' + i, description: i ? '检查键盘与无障碍体验' : '复核移动端交互' } })) };
      }
      fixture.final++;
      return { text: summary };
    }
    return { text: request.tools.length ? initial : '' };
  };
}

export const identityAgents = {
  id: 'identity-agents', mode: 'local-model-fixture',
  scope: 'Windows Electron UI with isolated agent, rooms and two local model IDs.',
  coverage: ['identity directory, workspace selection and inline profile', 'private and room identities', 'private drafts after reload', 'learning from a correction',
    'native close to tray with two collaborators', 'collaboration card and reload', 'edit and remove a private note',
    'session schedule retry after response loss and pause', 'room-specific name', 'member usage and reusable specialist',
    'direct model labels before send, after reset and during an active reply'],
  limits: ['Scripted loopback provider, no hosted models or real billing.', 'Simulated response loss after a real local schedule POST.', 'Restore by opening Piora again, no tray menu click or machine sleep.', 'Installer execution requires separate verification.'],
  prepare,
  async run({ page, paths, directory, step, waitUntil, reload }) {
    assert.equal(process.platform, 'win32');
    const dialog = page.getByRole('dialog').last();
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' }).first();
    const click = name => button(name).click();
    const choose = name => button(name, dialog).click();
    const hit = text => page.getByText(text, { exact: true }).first().waitFor();
    const editor = page.locator('textarea:visible').last();
    const shot = async name => {
      await page.mouse.move(4, 65);
      await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' });
    };
    const open = async name => {
      await click('智能体');
      await choose(new RegExp('^' + name + '( |$)'));
      await dialog.waitFor({ state: 'hidden' });
      await button('查看资料 ' + name).waitFor();
      await editor.waitFor();
    };
    async function send(text) {
      await editor.fill(text);
      await click('发送');
    }
    await step('directory-and-inline-create', async () => {
      // Keep fixture labels deterministic on English-language Windows runners.
      await page.evaluate(() => localStorage.setItem('pi-locale', 'zh-CN'));
      await reload();
      await page.locator('[data-app-hydrated]').waitFor();
      await click('智能体');
      await dialog.getByRole('searchbox').waitFor();
      await choose('切换项目');
      const path = page.locator('#directory-path');
      await waitUntil(async () => Boolean(await path.inputValue()), 'initial workspace path');
      await path.fill(join(directory, 'Example')); await path.press('Enter');
      await button('选择此文件夹').click();
      await hit('Example');
      await choose('切换项目'); await click('不关联项目');
      await hit('不关联项目');
      await choose('新建群聊');
      await choose(/阿码/); await choose(/小审/); await choose('新建');
      await page.getByPlaceholder('给智能体起个名字').fill('小满');
      await choose('保存并选中'); await hit('已选 3');
      await shot('roster'); await choose('发起群聊');
      await hit('今天一起做点什么？');
      await shot('welcome');
    });
    await step('two-drafts-and-reload', async () => {
      await open('阿码');
      await editor.fill('等我补充审查范围');
      await open('小审');
      assert.equal(await editor.inputValue(), '');
      await editor.fill('稍后复核变更');
      await open('阿码');
      await waitUntil(async () => await editor.inputValue() === '等我补充审查范围', 'first draft');
      await reload();
      await button('查看资料 阿码').waitFor();
      await waitUntil(async () => await editor.inputValue() === '等我补充审查范围', 'restored first draft');
      await open('小审');
      await waitUntil(async () => await editor.inputValue() === '稍后复核变更', 'restored second draft');
      await open('阿码');
    });
    await step('private-preference-and-tray', async () => {
      const firstRequest = fixture.requests.length;
      const instruction = '以后审查先列风险';
      await send(instruction); await hit(initial);
      assert.equal(fixture.requests.slice(firstRequest).find(request => request.tools.length)?.task, instruction,
        'an immediate edit after returning to a private chat must replace its saved draft in the model request');
      await button('记忆已更新').click({ timeout: 20_000 });
      await hit('审查时先列风险，再给出建议。');
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      const hwnd = await trayWindow(paths.debugPort, 'find');
      await send(task);
      await waitUntil(() => fixture.requests.filter(isHelper).length === 2 || fixture.failures.length, 'both invited reviewers');
      assert.deepEqual(fixture.failures, []);
      const privateRequest = fixture.requests.find(r => r.tools.length && r.task.includes(task));
      assert.match(privateRequest.systemPrompt, /审查时先列风险/);
      await hit('协作中');
      assert.doesNotMatch(await page.locator('body').innerText(), /Agent, Agent|expert:|@.{1,50}-[a-f0-9]{8}/);
      await shot('working');
      await trayWindow(paths.debugPort, 'close', hwnd);
      // CDP may emulate an active page for a hidden window. Verify the
      // Win32 handle, then wait for a durable answer before restoring it.
      await trayWindow(paths.debugPort, 'hidden', hwnd);
      release();
      await waitUntil(() => fixture.final === 1, 'summary while hidden');
      await waitUntil(async () => await persistedAnswers(join(paths.agent, 'sessions')) === 1, 'one durable answer while hidden');
      await trayWindow(paths.debugPort, 'hidden', hwnd);
      await reopen();
      await trayWindow(paths.debugPort, 'visible', hwnd);
      await page.bringToFront();
      await hit(summary);
      await hit('协作完成');
      const group = page.locator('[data-collaboration-group="2"]');
      assert.equal(await group.count(), 1);
      const header = group.locator(':scope > summary');
      await header.click();
      await waitUntil(async () => await group.locator('[data-subagent-status="completed"]:visible').count() === 2, 'both reviews are accessible');
      await header.click();
      assert.equal(await group.locator('[data-subagent-status]:visible').count(), 0);
      await shot('summary');
    });
    await step('memory-and-schedules', async () => {
      await click('查看资料 阿码'); await choose('记忆');
      await hit('审查时先列风险，再给出建议。'); await shot('memory');
      await choose('添加记忆');
      await dialog.getByLabel('记住什么').fill('这条便签只在私聊使用');
      await dialog.getByLabel('适用范围').selectOption({ label: '当前私聊' });
      await choose('保存');
      const note = dialog.locator('article').filter({ hasText: '这条便签' });
      await button('修改记忆', note).click();
      await dialog.getByLabel('记住什么').fill('这条便签已修改');
      await choose('保存');
      await hit('这条便签已修改');
      await button('忘记', note).click(); await button('确认忘记', note).click();
      await note.waitFor({ state: 'detached' });
      await hit('审查时先列风险，再给出建议。');
      await choose('定时任务'); await choose('新建定时任务');
      await dialog.getByLabel('任务说明').fill('汇总昨日进度，标出需要我确认的事。');
      await shot('schedule');
      // Drop only the first successful response, after the application has
      // written both the real automation and its card. Retry via the same UI.
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = async function(input, init) {
          const response = await original.call(window, input, init);
          if (response.status === 201 && init?.method === 'POST' && new URL(response.url).pathname === '/api/automations') {
            window.fetch = original;
            throw new TypeError('TEST_RESPONSE_LOST');
          }
          return response;
        };
      });
      await choose('保存'); await dialog.getByRole('alert').filter({ hasText: 'TEST_RESPONSE_LOST' }).waitFor();
      await choose('保存'); await choose('暂停'); await button('恢复', dialog).waitFor();
      const state = JSON.parse(await readFile(join(paths.agent, 'piora', 'automations', 'state.json'), 'utf8'));
      assert.equal(state.automations.length, 1);
      assert.equal(state.automations[0].status, 'PAUSED');
      const sessions = join(paths.agent, 'sessions');
      let cards = 0;
      for (const file of await readdir(sessions, { recursive: true })) {
        if (!file.endsWith('.jsonl')) continue;
        const lines = (await readFile(join(sessions, file), 'utf8')).split('\n');
        cards += lines.filter(line => line.includes('piora-automation') && JSON.parse(line).customType === 'piora-automation').length;
      }
      assert.equal(cards, 1);
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      await reload(); await hit(summary);
      await hit('协作完成');
      assert.equal(fixture.final, 1);
    });
    await step('room-override-and-collaboration', async () => {
      await click('智能体'); await choose('新建群聊');
      await choose(/阿码/); await choose(/小文/);
      await choose('发起群聊'); await hit('今天一起做点什么？');
      await click('成员'); await page.locator('summary').filter({ hasText: '小文' }).first().click();
      await click('仅此群');
      await page.getByLabel('群昵称').fill('主笔'); await choose('保存');
      await dialog.waitFor({ state: 'hidden' });
      await hit('主笔'); await click('成员');
      await editor.fill(task); await editor.press('Enter');
      await hit(summary);
      await click('成员');
      const details = page.locator('summary').filter({ hasText: '协作用量' }).first();
      await details.click();
      await page.getByText(/费用未知/).first().waitFor();
      await hit('240 tok');
      await hit('2 位成员');
      assert.doesNotMatch(await page.locator('body').innerText(), /expert:|@.{1,50}-[a-f0-9]{8}/);
      await shot('room-summary');
      await click('存为智能体'); await button('已保存到智能体').waitFor();
      assert.equal(fixture.final, 2);
      assert.equal(fixture.requests.filter(isHelper).length, 4);
      const runsRoot = join(paths.agent, 'piora', 'subagent-runs');
      const files = (await readdir(runsRoot, { recursive: true })).filter(n => n.endsWith('.json'));
      const records = await Promise.all(files.map(async file => JSON.parse(await readFile(join(runsRoot, file), 'utf8'))));
      assert.equal(records.length, 4);
      assert.equal(new Set(records.map(row => row.agentId)).size, 4);
      assert.ok(records.every(row => row.status === 'completed' && row.totalTokens === 60));
      assert.equal(records.filter(row => row.assignment.roomId).length, 2);
      for (const helper of fixture.requests.filter(isHelper)) {
        assert.ok(!helper.tools.includes('Agent'));
        assert.doesNotMatch(helper.systemPrompt, /审查时先列风险/);
      }
      assert.match(fixture.requests.filter(r => r.task.includes(task) && r.tools.length).at(-1).systemPrompt, /审查时先列风险/);
      assert.deepEqual(fixture.failures, []);
    });
    await step('private-model-before-send', async () => {
      const primary = 'subagent', reader = 'subagent-reader';
      const modelButton = id => button('选择模型，当前为' + (id === reader ? 'Subagent Reader Fixture' : 'Subagent Fixture'));
      const update = async id => {
        await click('查看资料 小满');
        const more = button('更多设置', dialog);
        if (await more.getAttribute('aria-expanded') === 'false') await more.click();
        await dialog.locator('select').selectOption({ value: id ? JSON.stringify(['desktop-subagent-fixture', id]) : '' });
        await choose('保存'); await dialog.waitFor({ state: 'hidden' });
      };
      const probe = async (index, model) => {
        await send(modelProbes[index]);
        const requests = () => fixture.requests.filter(r => r.tools.length && r.task === modelProbes[index]);
        await waitUntil(() => requests().length > 0, 'provider received model probe');
        assert.deepEqual(requests().map(r => r.model), [model]);
      };
      await open('小满');
      await update(primary); await modelButton(primary).waitFor();
      await probe(0, primary); await hit(modelProbes[0] + '完成');
      await button('停止智能体').waitFor({ state: 'hidden' });
      const draft = '改完模型再发送';
      await editor.fill(draft);
      await update(reader); await modelButton(reader).waitFor();
      assert.equal(await editor.inputValue(), draft);
      await reload(); await button('查看资料 小满').waitFor(); await modelButton(reader).waitFor();
      await update(''); await modelButton(primary).waitFor();
      assert.equal(await editor.inputValue(), draft);
      await update(reader); await modelButton(reader).waitFor(); await shot('model-before-send');
      await probe(1, reader);
      await update(primary);
      assert.ok(await modelButton(reader).isVisible(), 'a live reply keeps its current model');
      finishModelProbe();
      await hit(modelProbes[1] + '完成'); await modelButton(primary).waitFor();
      await probe(2, primary); await hit(modelProbes[2] + '完成');
      assert.deepEqual(fixture.requests.filter(r => r.tools.length && modelProbes.includes(r.task)).map(r => r.model),
        [primary, reader, primary]);
      assert.deepEqual(fixture.failures, []);
    });
  },
};
