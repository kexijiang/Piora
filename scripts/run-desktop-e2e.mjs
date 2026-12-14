import { companionScaling } from "./desktop-e2e/scenarios/companion-scaling.mjs";
import { sendPredictionNavigation } from "./desktop-e2e/scenarios/send-prediction-navigation.mjs";
import { browserSessionNavigation } from "./desktop-e2e/scenarios/browser-session-navigation.mjs";
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDesktopScenario } from './desktop-e2e/harness.mjs';
import { stopShell, stopBash } from './desktop-e2e/scenarios/stop-shell.mjs';
import { settingsTheme } from './desktop-e2e/scenarios/settings-theme.mjs';
import { browserPersistence } from './desktop-e2e/scenarios/browser-persistence.mjs';
import { browserHome } from './desktop-e2e/scenarios/browser-home.mjs';
import { browserMenu, browserMenuNative, browserMenuAppearance } from './desktop-e2e/scenarios/browser-menu.mjs';
import { browserLogin } from './desktop-e2e/scenarios/browser-login.mjs';
import { browserUpload } from './desktop-e2e/scenarios/browser-upload.mjs';
import { browserSettings } from './desktop-e2e/scenarios/browser-settings.mjs';
import { desktopExtensions } from './desktop-e2e/scenarios/desktop-extensions.mjs';
import { harmonyMirror } from './desktop-e2e/scenarios/harmony-mirror.mjs';
import { companionPanel } from './desktop-e2e/scenarios/companion-panel.mjs';
import { harmonyLogs } from './desktop-e2e/scenarios/harmony-logs.mjs';
import { planGoal } from './desktop-e2e/scenarios/plan-goal.mjs';
import { usageDashboard } from './desktop-e2e/scenarios/usage-dashboard.mjs';
import { identityAgents } from './desktop-e2e/scenarios/identity-agents.mjs';
import { subagents } from './desktop-e2e/scenarios/subagents.mjs';
import { subagentsReal } from './desktop-e2e/scenarios/subagents-real.mjs';
import { chatContextMenu } from './desktop-e2e/scenarios/chat-context-menu.mjs';
import { chatHistoryFull } from './desktop-e2e/scenarios/chat-history-full.mjs';
import { chatTimelineNavigation } from './desktop-e2e/scenarios/chat-timeline-navigation.mjs';
import { intelligentUi } from './desktop-e2e/scenarios/intelligent-ui.mjs';
import { speechManualImport } from './desktop-e2e/scenarios/speech-manual-import.mjs';
import { workspaceIssueFixes } from './desktop-e2e/scenarios/workspace-issue-fixes.mjs';
import { worktreeChatLayout } from './desktop-e2e/scenarios/worktree-chat-layout.mjs';
import { workspaceAppearance } from './desktop-e2e/scenarios/workspace-appearance.mjs';
import { trashRestore } from './desktop-e2e/scenarios/trash-restore.mjs';
import { activityView } from './desktop-e2e/scenarios/activity-view.mjs';
import { studio, studioAndroid, studioAndroidPicker } from './desktop-e2e/scenarios/studio.mjs';
import { studioShare } from './desktop-e2e/scenarios/studio-share.mjs';
import { studioRecovery } from './desktop-e2e/scenarios/studio-recovery.mjs';
import { studioJournal } from './desktop-e2e/scenarios/studio-journal.mjs';
import { studioManuscript } from './desktop-e2e/scenarios/studio-manuscript.mjs';
import { studioFill } from './desktop-e2e/scenarios/studio-fill.mjs';
import { studioRecent } from './desktop-e2e/scenarios/studio-recent.mjs';
import { studioBackup } from './desktop-e2e/scenarios/studio-backup.mjs';
import { studioRecap } from './desktop-e2e/scenarios/studio-recap.mjs';
import { studioVersions } from './desktop-e2e/scenarios/studio-versions.mjs';
import { studioRehearse } from './desktop-e2e/scenarios/studio-rehearse.mjs';
import { studioAudit } from './desktop-e2e/scenarios/studio-audit.mjs';
import { studioVerify } from './desktop-e2e/scenarios/studio-verify.mjs';
import { studioThemes } from './desktop-e2e/scenarios/studio-themes.mjs';
import { studioFind } from './desktop-e2e/scenarios/studio-find.mjs';
import { studioDraft } from './desktop-e2e/scenarios/studio-draft.mjs';
import { studioExcerpts } from './desktop-e2e/scenarios/studio-excerpts.mjs';
import { studioFolder } from './desktop-e2e/scenarios/studio-folder.mjs';
import { studioFlow } from './desktop-e2e/scenarios/studio-flow.mjs';
import { studioModel } from './desktop-e2e/scenarios/studio-model.mjs';
import { studioInterface } from './desktop-e2e/scenarios/studio-interface.mjs';
import { studioData } from './desktop-e2e/scenarios/studio-data.mjs';
import { studioDocuments } from './desktop-e2e/scenarios/studio-documents.mjs';
import { studioTable } from './desktop-e2e/scenarios/studio-table.mjs';
import { studioPhoneCalendar, studioAndroidCalendar } from './desktop-e2e/scenarios/studio-phone-calendar.mjs';
import { studioBatch } from './desktop-e2e/scenarios/studio-batch.mjs';
import { studioReading } from './desktop-e2e/scenarios/studio-reading.mjs';
import { studioQuestions } from './desktop-e2e/scenarios/studio-questions.mjs';
import { studioConsent } from './desktop-e2e/scenarios/studio-consent.mjs';
import { studioExtract } from './desktop-e2e/scenarios/studio-extract.mjs';
import { studioInsight } from './desktop-e2e/scenarios/studio-insight.mjs';
import { studioOnboard } from './desktop-e2e/scenarios/studio-onboard.mjs';
import { studioStart } from './desktop-e2e/scenarios/studio-start.mjs';
import { studioCollect } from './desktop-e2e/scenarios/studio-collect.mjs';
import { studioCalendar } from './desktop-e2e/scenarios/studio-calendar.mjs';
import { studioRelay } from './desktop-e2e/scenarios/studio-relay.mjs';
import { studioHandoff } from './desktop-e2e/scenarios/studio-handoff.mjs';

const scenarios = [sendPredictionNavigation, companionScaling, settingsTheme, stopShell, stopBash, desktopExtensions, browserHome, browserPersistence, browserMenu, browserMenuNative, browserMenuAppearance, browserLogin, browserUpload, browserSettings, harmonyMirror, companionPanel, harmonyLogs, planGoal, usageDashboard, identityAgents, subagents, subagentsReal, chatContextMenu, chatHistoryFull, workspaceIssueFixes, worktreeChatLayout];

scenarios.push(browserSessionNavigation, workspaceAppearance, trashRestore, activityView, chatTimelineNavigation, speechManualImport, intelligentUi);
scenarios.push(studio, studioAndroid, studioAndroidPicker, studioFlow, studioFolder, studioExcerpts, studioDraft, studioThemes, studioFind, studioVerify, studioAudit, studioRehearse, studioVersions, studioRecap, studioBackup, studioRecent, studioFill, studioShare, studioRecovery, studioModel, studioInterface, studioData, studioDocuments, studioTable, studioStart, studioOnboard, studioInsight, studioExtract, studioConsent, studioQuestions, studioReading, studioBatch, studioPhoneCalendar, studioAndroidCalendar, studioHandoff, studioCalendar, studioRelay, studioCollect);

scenarios.push(studioManuscript);
scenarios.push(studioJournal);

export function parseOptions(args) {
  const options = { scenario: 'settings-theme' };
  const names = { '--scenario': 'scenario', '--timeout-ms': 'timeoutMs', '--step-timeout-ms': 'stepTimeoutMs',
    '--port': 'port', '--debug-port': 'debugPort', '--fail-at': 'failAt', '--electron-dist': 'electronDist', '--executable': 'executable' };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '--list') { options[arg.slice(2)] = true; continue; }
    if (!names[arg] || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Invalid option: ${arg}`);
    const value = args[++index], key = names[arg];
    if (['port', 'debugPort', 'timeoutMs', 'stepTimeoutMs'].includes(key)) {
      const number = Number(value), isPort = key.endsWith('Port') || key === 'port';
      if (!Number.isInteger(number) || number < (isPort ? 1024 : 1) || number > (isPort ? 65535 : 3_600_000)) throw new Error(`Invalid ${arg}: ${value}`);
      options[key] = number;
    } else options[key] = value;
  }
  if (options.port && options.port === options.debugPort) throw new Error('Application and CDP ports must differ');
  if (options.executable && options.port && options.port < 20000) throw new Error('Packaged desktop application port must be 20000–65535');
  if (!scenarios.some(scenario => scenario.id === options.scenario)) throw new Error(`Unknown scenario: ${options.scenario}`);
  return options;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help || options.list) {
    console.log('Usage: npm run test:desktop:e2e -- [--scenario ' + scenarios.map(scenario => scenario.id).join('|') + '] [--timeout-ms 600000] [--step-timeout-ms 30000] [--port N] [--debug-port N] [--fail-at STEP]\nScenarios: settings-theme (no model), desktop-extensions (no model or download), stop-shell (local model fixture, real PowerShell), stop-bash (local model fixture, real Git Bash), browser-persistence (local website fixture), browser-login (local model and login fixture), harmony-mirror (authorized HDC device, no model), companion-panel (Turbopack clipboard, no model), harmony-logs (local log fixtures and device stream fixture, no model), plan-goal (local model fixture, real workflow tools and restart), usage-dashboard (synthetic histories, real usage API, no model)');
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('Desktop test interrupted'));
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(name, stop);
  try {
    const scenario = scenarios.find(candidate => candidate.id === options.scenario);
    const result = await runDesktopScenario({ ...options, root: resolve(import.meta.dirname, '..'), scenario, signal: controller.signal });
    console.log(JSON.stringify({ status: result.report.status, directory: result.directory, failedStep: result.report.failedStep, error: result.report.error?.message }));
    process.exitCode = result.report.status === 'passed' ? 0 : result.report.status === 'cancelled' ? 130 : 1;
  } finally {
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(name, stop);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
