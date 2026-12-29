import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const TOOL = 'computer_control';
const OPERATIONS = new Set(['observe', 'click', 'invoke', 'drag', 'scroll', 'type', 'key', 'zoom', 'wait', 'verify', 'release', 'status', 'help']);
const words = content => typeof content === 'string' ? content :
  (content ?? []).filter(block => block.type === 'text').map(block => block.text).join('');
const samePath = (a, b) => typeof a === 'string' && resolve(a).toLowerCase() === resolve(b).toLowerCase();

// Never put an unexpected dialog, provider response, tool argument, path or
// screenshot into the evidence file, including on an assertion failure.
class ScenarioError extends Error {}
function check(condition, reason) {
  if (!condition) throw new ScenarioError(reason);
}
function classifyError(value) {
  let text = value instanceof Error ? value.message : String(value ?? '');
  if (text.startsWith('{')) {
    try {
      const result = JSON.parse(text);
      if (typeof result.error === 'string') text = result.error;
    } catch { /* Use the unstructured error for classification only. */ }
  }
  for (const [pattern, category] of [
    [/\b429\b|rate[ _-]?limit|too many requests/i, 'rate-limit'],
    [/\b40[13]\b|unauthorized|authentication|invalid api key|token expired/i, 'authentication'],
    [/\b402\b|insufficient balance|insufficient quota/i, 'billing'],
    [/time[ _-]?out|timed out|deadline exceeded/i, 'timeout'],
    [/abort|cancel/i, 'cancelled'],
    [/stale|changed during|frame expired|out of date/i, 'stale-frame'],
    [/focus|foreground|in front|user_active/i, 'foreground'],
    [/denied|declined|not permitted|permission|approval/i, 'permission'],
    [/not connected|connection|transport|failed to fetch|ECONN|ENOTFOUND/i, 'connection'],
    [/execution context was destroyed|target page.*closed|navigation/i, 'navigation'],
    [/\bimage(s)?\b|vision|screenshot/i, 'image'],
    [/argument|invalid|unknown operation/i, 'arguments'],
  ]) if (pattern.test(text)) return category;
  return 'other';
}

async function diskMessages(agent, id) {
  const root = join(agent, 'sessions');
  const names = await readdir(root, { recursive: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = names.filter(name => name.endsWith('_' + id + '.jsonl'));
  if (!files.length) return [];
  check(files.length === 1, 'ambiguous-session-file');
  const lines = (await readFile(join(root, files[0]), 'utf8')).trim().split(/\r?\n/);
  if (!lines[0]) return [];
  const entries = [];
  for (const [i, line] of lines.entries()) {
    try { entries.push(JSON.parse(line)); }
    catch {
      if (i + 1 === lines.length) return []; // An append can be in flight.
      throw new ScenarioError('invalid-transcript');
    }
  }
  check(entries[0].type === 'session' && entries[0].id === id, 'wrong-session-file');
  return entries.filter(e => e.type === 'message').map(e => e.message);
}

function summarize(messages, options) {
  const { provider, modelId, backend, prompt, expectedText } = options;
  const users = messages.filter(m => m.role === 'user');
  const assistants = messages.filter(m => m.role === 'assistant');
  const results = new Map(messages.filter(m => m.role === 'toolResult').map(m => [m.toolCallId, m]));
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  const actions = [];
  for (const message of assistants) {
    let subtotal = 0;
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      const value = message.usage?.[key];
      if (!Number.isFinite(value) || value < 0) continue;
      usage[key] += value;
      subtotal += value;
    }
    const total = message.usage?.totalTokens;
    usage.totalTokens += Number.isFinite(total) && total > 0 ? total : subtotal;
    for (const call of message.content.filter(block => block.type === 'toolCall')) {
      const result = results.get(call.id);
      const operation = call.arguments?.operation;
      const recognized = call.name === TOOL && OPERATIONS.has(operation);
      const error = result?.isError || result?.details?.isError;
      const image = result?.content?.some(block => block.type === 'image') ?? false;
      actions.push({
        operation: recognized ? operation : 'unexpected',
        ok: !!result && recognized && result.toolName === TOOL && !error,
        image, backendMatches: !image || result?.details?.backend === backend,
        ...(error ? { error: classifyError(words(result.content)) } : {}),
      });
    }
  }
  const last = messages.at(-1);
  const answer = last?.role === 'assistant' ? words(last.content) : '';
  return {
    usage, actions, requests: assistants.length, userMessages: users.length,
    submittedOnce: users.length === 1 && words(users[0].content).includes(prompt),
    modelMatches: !!assistants.length && assistants.every(m => m.provider === provider && m.model === modelId),
    images: actions.filter(a => a.image).length,
    answered: !!answer.trim() && last.stopReason === 'stop',
    expectedTextMatched: expectedText == null ? null :
      expectedText instanceof RegExp ? new RegExp(expectedText).test(answer) : answer.includes(expectedText),
    ...(last?.errorMessage ? { modelError: classifyError(last.errorMessage) } : {}),
  };
}

async function approve(page, options, report, signal) {
  const { backend, provider, modelId, appName, appId, afterApproval, validateAction } = options;
  const dialog = page.locator('[role="dialog"]:visible').filter({ has: page.locator('.extension-prompt-header') });
  if (!(await dialog.count())) return false;
  check(await dialog.count() === 1, 'ambiguous-dialog');
  const title = await dialog.locator('.extension-prompt-header > div').first().textContent();
  const body = await dialog.locator('.extension-prompt-body').textContent();
  let button, kind;
  if (title === '批准工具操作 · ' + TOOL || title === 'Approve tool operation · ' + TOOL) {
    let evidence;
    try { evidence = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)); }
    catch { throw new ScenarioError('unrecognized-tool-evidence'); }
    check(evidence.tool === TOOL && samePath(evidence.cwd, options.cwd), 'unexpected-tool-scope');
    const { operation, input } = evidence.args ?? {};
    check(OPERATIONS.has(operation), 'unexpected-operation');
    check(input?.app == null || [appName, appId].includes(input.app), 'unexpected-application');
    check(operation !== 'observe' || !!input?.app || report.approvals.application > 0, 'unscoped-observation');
    check(await validateAction(evidence.args) === true, 'action-not-allowed');
    button = /^(允许本次|Allow once)$/;
    kind = 'tool';
  } else if (title === '确认发送 IDE 保存快捷键？' || title === 'Send the IDE save shortcut?') {
    check(report.approvals.application > 0 && report.approvals.tool > 0 &&
      await options.validateEditorConsent?.('save-all') === true, 'unverified-save-scope');
    button = /^(确认|Confirm)$/;
    kind = 'save';
  } else {
    check(report.approvals.tool > 0, 'missing-tool-approval');
    const model = provider + '/' + modelId;
    const zh = title.startsWith('允许操作 ');
    const prefix = zh ? '本次任务可操作应用、使用键鼠并将截图发送至 ' + model + '。\n' :
      'Allow this task to operate the application, use input devices and send screenshots to ' + model + '.\n';
    const expectedTitle = app => zh ? '允许操作 ' + app + '？' : 'Allow control of ' + app + '?';
    check(body.startsWith(prefix), 'unexpected-consent-model');
    const reason = body.slice(prefix.length);
    const application = title === expectedTitle(appName) && reason === appId;
    const dsh = backend === 'dsh' && report.approvals.application > 0 && title === expectedTitle(appId)
      && reason.startsWith('Allow computer use to launch if needed, read, capture, and control ');
    const foreground = backend === 'dsh' && report.approvals.application >= 2 && title === expectedTitle(appId)
      && reason.startsWith('Allow the agent to directly control your keyboard and mouse?')
      && await options.validateEditorConsent?.('system-input') === true;
    check(application || dsh || foreground, 'unexpected-application-consent');
    button = /^(确认|Confirm)$/;
    kind = foreground ? 'foreground' : 'application';
  }
  check(report.approvals.tool + report.approvals.application < 60, 'approval-limit');
  if (!report.approvals.tool && !report.approvals.application) await afterApproval?.();
  // Pin the button to this dialog and recheck after an asynchronous fixture focus change.
  const target = await dialog.getByRole('button', { name: button }).elementHandle({ timeout: 3000 });
  check(await target.evaluate((node, expected) => {
    const root = node.closest('[role="dialog"]');
    return root?.querySelector('.extension-prompt-header > div')?.textContent === expected.title
      && root?.querySelector('.extension-prompt-body')?.textContent === expected.body;
  }, { title, body }), 'approval-changed');
  signal.throwIfAborted();
  await target.click({ timeout: 5000 });
  report.approvals[kind] = (report.approvals[kind] ?? 0) + 1;
  await afterApproval?.(kind);
  return true;
}

// Track the exact submission generated by the real UI. A session-wide abort
// can stop a later prompt if our timeout races a new turn.
function submittedKey(request, endpoint, prompt) {
  if (request.method() !== 'POST' || request.url() !== endpoint) return;
  let body;
  try { body = request.postDataJSON(); }
  catch { return; }
  if (!['prompt', 'submit_input'].includes(body?.type) || body.message !== prompt ||
      (body.delivery != null && body.delivery !== 'next_turn')) return;
  const key = body.idempotencyKey;
  if (typeof key === 'string' && key.trim() && key.length <= 512) return key;
}

async function cancelSubmission(page, endpoint, idempotencyKey) {
  const { origin } = new URL(endpoint);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (new URL(page.url()).origin !== origin) return 'wrong-origin';
      return await page.evaluate(async ({ endpoint, idempotencyKey }) => {
        if (location.origin !== new URL(endpoint).origin) return 'wrong-origin';
        const response = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(5000),
          body: JSON.stringify({ type: 'cancel_prompt_submission', idempotencyKey }),
        });
        if (!response.ok) return 'rejected';
        const { data } = await response.json();
        if (!data?.accepted || !endpoint.endsWith('/' + data.sessionId)) return 'unconfirmed';
        return ['cancellation_pending', 'cancelled', 'completed', 'failed', 'interrupted', 'expired'].includes(data.status)
          ? data.status : 'unconfirmed';
      }, { endpoint, idempotencyKey });
    } catch (error) {
      // The exact-key cancellation is idempotent, even across a dev reload.
      if (attempt || !['connection', 'navigation', 'timeout'].includes(classifyError(error))) return 'unconfirmed';
      await delay(250);
    }
  }
}

/** One independent prompt in the caller's isolated Electron profile. The
 * caller owns model configuration and verifies effects on its own fixture. */
export async function runComputerRealChat({ page, origin, paths, directory, step, waitUntil, signal }, options) {
  const { cwd, provider = 'deepseek', modelId = 'deepseek-flash', label, backend, prompt, operations = [] } = options;
  check(typeof label === 'string' && /^[a-zA-Z0-9_-]+$/.test(label) && cwd && prompt && options.appName && options.appId &&
    ['native', 'dsh'].includes(backend), 'invalid-fixture');
  const settings = { ...options, provider, modelId };
  const report = { backend, status: 'failed', approvals: { tool: 0, application: 0 }, toolsVerified: false };
  const began = Date.now();
  const lifetime = new AbortController();
  const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  let sessionId, endpoint, idempotencyKey;
  const update = async () => {
    const messages = await diskMessages(paths.agent, sessionId);
    if (messages.length) Object.assign(report, summarize(messages, settings));
    return messages;
  };
  const checkTools = async () => {
    const names = await page.evaluate(async id => {
      const response = await fetch('/api/agent/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'get_tools' }) });
      if (!response.ok) return [];
      return (await response.json()).data.filter(tool => tool.active).map(tool => tool.name);
    }, sessionId);
    check(names.length === 1 && names[0] === TOOL, 'unexpected-active-tools');
    report.toolsVerified = true;
  };
  try {
    check(typeof settings.validateAction === 'function', 'missing-action-allowlist');
    check(!options.resumeSessionId, 'resume-not-supported');
    await step(label + '-prepare-isolated-runtime', async () => {
      const created = await page.evaluate(async body => {
        const response = await fetch('/api/agent/new', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
        if (!response.ok) return null;
        const { sessionId, toolPermission } = await response.json();
        return { sessionId, mode: toolPermission?.mode };
      }, { type: 'ensure_session', cwd, provider, modelId, thinkingLevel: 'off', permissionMode: 'ask',
        toolNames: [TOOL], capabilitySelection: { preset: 'custom', enabledCapabilityIds: ['tool:' + TOOL] } });
      check(created && /^[a-f0-9-]{36}$/i.test(created.sessionId), 'session-initialization');
      sessionId = created.sessionId;
      endpoint = new URL('/api/agent/' + sessionId, origin).href;
      await options.onSession?.(sessionId);
      check(created.mode === 'ask', 'approval-mode');
      await page.goto(origin + '/?session=' + sessionId, { waitUntil: 'domcontentloaded' });
      await page.locator('textarea:visible').first().waitFor();
      await checkTools();
      const approvalsEnabled = await page.evaluate(async () => {
        const response = await fetch('/api/settings/tool-approval', { cache: 'no-store' });
        return response.ok && (await response.json()).enabled === true;
      });
      check(approvalsEnabled, 'approval-disabled');
      check(!(await diskMessages(paths.agent, sessionId)).length, 'nonempty-session');
    });
    await step(label + '-submit-through-chat', async () => {
      const composer = page.locator('textarea:visible').first();
      await composer.fill(prompt);
      check(await composer.inputValue() === prompt, 'composer-content');
      check(new URL(page.url()).searchParams.get('session') === sessionId, 'wrong-chat');
      const capture = request => { idempotencyKey ??= submittedKey(request, endpoint, prompt); };
      page.on('request', capture);
      try {
        active.throwIfAborted();
        await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
        await waitUntil(() => !!idempotencyKey, 'the isolated UI submission');
      } finally {
        page.off('request', capture);
      }
    });
    await step(label + '-approve-and-observe', async () => {
      await waitUntil(async () => {
        active.throwIfAborted();
        check(new URL(page.url()).searchParams.get('session') === sessionId, 'chat-changed');
        if (await approve(page, settings, report, active)) return false;
        const state = await page.evaluate(async id => {
          const response = await fetch('/api/agent/' + id + '?view=chat', { cache: 'no-store' });
          if (!response.ok) return null;
          const { state } = await response.json();
          return { idle: state?.runtime === 'idle', failed: !!state?.lastPromptFailed };
        }, sessionId).catch(error => {
          if (/execution context was destroyed|navigation|failed to fetch/i.test(error.message)) return null;
          throw error;
        });
        check(!state?.failed, 'prompt-failed');
        if (!state?.idle) return false;
        const messages = await update();
        return messages.length > 0 && messages.at(-1).role === 'assistant' && messages.at(-1).stopReason !== 'toolUse';
      }, 'isolated desktop conversation to finish');
    });
    await step(label + '-verify-persisted-conversation', async () => {
      await checkTools();
      const messages = await update();
      check(report.submittedOnce && report.answered && report.modelMatches, 'incomplete-conversation');
      check(report.usage.totalTokens > 0 && report.usage.output > 0, 'missing-usage');
      check(report.approvals.tool > 0 && report.approvals.application > 0, 'missing-approval');
      check(report.images > 0 && report.actions.every(a => a.backendMatches), 'missing-backend-image');
      check(report.actions.every(a => a.operation !== 'unexpected'), 'unexpected-tool');
      check(operations.every(operation => report.actions.some(a => a.operation === operation && a.ok)), 'missing-required-operation');
      check(report.expectedTextMatched !== false, 'unexpected-final-answer');
      await options.verifyMessages?.(messages);
      report.status = 'passed';
    });
    return report;
  } catch (error) {
    lifetime.abort();
    report.status = 'failed';
    report.failure = error instanceof ScenarioError ? error.message : classifyError(error);
    report.cancellation = idempotencyKey ? await cancelSubmission(page, endpoint, idempotencyKey) : 'no-submission';
    if (sessionId) await update().catch(() => {});
    if (report.failure === 'prompt-failed' && report.modelError && report.modelError !== 'other') {
      report.failure = report.modelError;
    }
    throw new Error(label + ' computer-real failed (' + report.failure + ')');
  } finally {
    report.durationMs = Date.now() - began;
    await writeFile(join(directory, label + '-computer-real.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
