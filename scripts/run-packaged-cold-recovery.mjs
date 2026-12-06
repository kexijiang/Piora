import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDesktopScenario } from './desktop-e2e/harness.mjs';
import { performanceDiagnostic, readProductFixtureToken } from './desktop-e2e/scenarios/performance-diagnostic.mjs';

assert.ok(process.argv[2], 'Pass the isolated exact packaged Piora.exe path');
assert.ok(process.env.PIORA_PERF_PACKAGED_CONTROL, 'Packaged control helper is required');
assert.ok(process.env.PIORA_PERF_PACKAGED_COLD_SWEEP, 'Packaged cold sweep helper is required');
const sweep = await import(pathToFileURL(process.env.PIORA_PERF_PACKAGED_COLD_SWEEP).href);
const { controlPackagedServer } = await import(pathToFileURL(process.env.PIORA_PERF_PACKAGED_CONTROL).href);
const fixtures = new Map();
const scenario = {
  ...performanceDiagnostic,
  id: 'packaged-cold-recovery',
  coverage: ['pre-launch seeded cold and warmed wrapper timing', 'packaged SDK extension A/B', 'packaged UI authentication bootstrap'],
  limits: ['real providers', 'user interaction timings in this sweep', 'native file-browser and terminal load in this sweep'],
  async prepare(args) {
    await performanceDiagnostic.prepare(args);
    const { directory, paths, report } = args;
    const [provider, model] = report.fixture.model.split('/');
    const cwd = report.fixture.cwd;
    const preparedSamples = await sweep.preparePackagedColdSweepSamples({ agentDirectory: paths.agent, cwd, provider, model });
    fixtures.set(directory, { provider, model, cwd, preparedSamples });
    report.fixture.coldSweepSeededBeforeLaunch = [...preparedSamples.safe, ...preparedSamples.experiment].flat().length;
  },
  async run({ directory, page, origin, paths, getBrowser, step }) {
    const fixture = fixtures.get(directory);
    fixtures.delete(directory);
    assert.ok(fixture);
    const serverDirectory = join(directory, 'server');
    const output = join(directory, 'cold-sweep');
    await mkdir(output);
    try {
      const token = await step('packaged-auth-and-probe', async () => {
        const secret = await readProductFixtureToken(page);
        assert.ok(secret, 'Authenticated same-origin control must use the isolated runtime token');
        await controlPackagedServer(serverDirectory, { action: 'status' });
        return secret;
      });
      await step('packaged-cold-sweep', () => sweep.runPackagedColdSweep({
        origin, headers: { 'X-Pi-Desktop-Token': token },
        agentDirectory: paths.agent, serverDirectory, output, ...fixture,
      }));
    } finally {
      const browserSession = await getBrowser().newBrowserCDPSession().catch(() => null);
      if (browserSession) await browserSession.send('Browser.close').catch(() => {});
    }
  },
};
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => controller.abort(new Error(signal)));
}
const result = await runDesktopScenario({
  root: resolve(import.meta.dirname, '..'), scenario, executable: resolve(process.argv[2]),
  verificationRoot: process.env.PIORA_PERF_VERIFICATION_ROOT,
  signal: controller.signal, timeoutMs: 1_200_000, stepTimeoutMs: 180_000,
});
console.log(JSON.stringify({ directory: result.directory, origin: result.report.origin, status: result.report.status,
  failedStep: result.report.failedStep, error: result.report.error, cleanupErrors: result.report.cleanupErrors }));
process.exitCode = result.report.status === 'passed' ? 0 : 1;
