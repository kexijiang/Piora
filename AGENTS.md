# Pi Web - Development Notes

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit`  
Lint: `npm run lint`  
**Never run `next build` during dev** — pollutes `.next/` and breaks `npm run dev`.
**Never build release packages locally** — push the release commit and tag, and let GitHub Actions build, verify, and publish all beta/stable artifacts.

## 提交与发布规范（长期执行）

### 开发验证与远端 CI

- 日常开发和问题修复都在同步后的 `main` 分支上完成，不为新任务创建开发分支。已有开发分支的待交付代码通过 PR 合回 `main`。

- 本地检查按开发需要选择，优先运行与改动直接相关的快速验证；不再要求提交或推送前完成本地 CI 门禁，也不因影响范围不清而默认运行全量测试。完整 CI 校验交由 GitHub Actions 执行。
- 修改行为时同步维护相关测试、选择器和断言，不得通过删除断言或降低断言强度掩盖问题。
- 提交说明与 PR 如实记录已执行的检查及结果、未执行的检查和已知失败；未运行、跳过、超时或未完成的检查不得写成通过。
- 推送后检查 GitHub CI 状态；失败时定位并修复，不能把“已触发”或“构建中”写成“已通过”。
- 继续禁止在开发目录运行 `next build` 和本地构建发布包。测试所需的 worker/desktop 测试夹具编译允许执行；其他操作系统和真实设备验收以对应 CI/硬件环境结果为准。

### 桌面交互自测

- `npm run test:desktop:e2e` 在独立配置、端口和 Next 输出目录启动真实开发桌面；当前场景为无需模型凭据的主题切换与刷新恢复。使用本任务独立 worktree，勿与同一 checkout 的交互式 dev launcher 并行。
- 行为修改时按需要选择或新增相关场景，复用 `scripts/desktop-e2e/` 的生命周期和报告。被验证的操作通过 UI 执行，接口或存储读取仅用于准备与核对，明确记录夹具边界。
- 产物保存在 `.verification/desktop-e2e-*`，失败、中断、未覆盖与复测分别记录；不得把模型模式、原生窗口、发布包或未运行平台写成通过。该入口不替代相关快速测试，不要求每次全量运行。详见 `docs/desktop-automated-testing.md`。

### 同步、更新说明与发布

- 后续 beta/stable 只构建和发布 Windows x64 NSIS 安装包；不得再生成便携 EXE、ZIP、Linux AppImage 或其他平台发布包。保留安装包自动更新所需的 blockmap、更新 YAML 与校验和文件。

- 每次提交前和每次推送前都必须先更新远端状态（至少执行 `git fetch`）并确认目标分支是否前进。若远端已有新提交，必须先在保留本地修改的前提下完成 rebase 或 merge、解决冲突，并按开发需要验证受影响部分；提交完成后、推送前再次检查，不能在未同步远端的状态下直接推送。
- 每次提交前梳理本次全部修改，同步维护本 PR 独立的 `changelog.d/<唯一标识>.<类型>.md`，普通开发 PR 不再修改 `CHANGELOG.md` 的 `Unreleased`。类型为 `feature`、`fix`、`change`、`internal`；使用清楚的中文说明用户可感知的变化，纯工程改动也应说明用途。确实无需发布说明时新增 `.skip.md` 并写明具体理由，由评审确认。片段格式与迁移步骤见 `changelog.d/README.md`。
- 已合入的片段不可修改；更正时新增片段。发布准备使用 `npm run changelog:release -- <版本> <YYYY-MM-DD>` 预览，加 `--write` 将已提交的片段与遗留 `Unreleased` 汇总到带日期的准确版本并消费片段。发布 PR 单独审核汇总结果；版本、锁文件等仍按发布规范同步，不得在每个开发 PR 的 CI 中回写汇总结果。
- 提交标题与正文写清实际改动、修复的问题及验证结果，不使用只有“修复一些问题”“优化体验”的笼统描述。未完成的安装或实机验证不得写成通过。
- 每次提交代码前，检查 GitHub 上是否有与本次改动直接对应的 Issue。修复推送并验证后，在对应 Issue 下评论，写明修复内容、提交链接和实际验证结果，然后将 Issue 标为已完成并关闭。
- 每次 beta/stable 发布同步根与桌面包版本、锁文件、README 版本说明及许可证清单，使用未占用的新标签；不得移动已发布标签。
- `CHANGELOG.md` 对应版本是唯一更新说明来源。GitHub Release 正文及更新元数据（`beta.yml` / `latest.yml`）必须包含同一份说明，使用户在应用“本次更新”界面能看到具体更新点。
- 打包前由 `electron-before-build.cjs` 生成说明，发布前验证更新元数据中的说明完整且与目标版本一致；缺失或不一致时必须修复，不能绕过检查发布。
- 发布包只在 GitHub Actions 构建。推送后确认仓库、标签、提交与工作流一致，明确报告“已触发”“构建中”“失败”或“已发布”，不能把推送标签当成发布完成。

### 架构边界与模块化约束

- 全仓架构与模块地图见 `docs/ARCHITECTURE_GUIDE.md`；修改跨模块能力前先明确归属与数据流边界。
- 避免继续向超过 800 行的核心大文件（如 `desktop/src/main.ts`、`components/ModelsConfig.tsx`、`components/AppShell.tsx`、`components/ChatInput.tsx`、`hooks/useAgentSession.ts`）追加新业务；新增功能应优先抽离为内聚子模块或通过窄接口接入。
- 新增服务端领域逻辑应放入对应领域子目录（如 `lib/rpc/`、`lib/harmony/`、`lib/ssh/`、`lib/shell/`），不再继续往 `lib/` 顶层平铺文件。
- 避免随意新增零散的 `globalThis.__*` 键；若因 Next.js HMR 需要跨热重载保持状态，应优先复用对应领域的注册表模块（如 `lib/rpc/registry.ts`）并确保退出/清理路径完整。

---

## Architecture

```
Browser                Next.js Server              AgentSession (in-process)
  │                        │                               │
  ├─ GET /api/sessions ────▶ reads ~/.pi/agent/sessions/   │
  ├─ GET /api/sessions/[id] reads .jsonl file directly     │
  ├─ GET /api/agent/running ───────▶ running id snapshot   │
  │                        │                               │
  ├─ send message ─────────▶ POST /api/agent/[id]          │
  │                        │   startRpcSession() ─────────▶│ createAgentSession()
  │                        │   session.send(cmd) ─────────▶│ session.prompt()
  │                        │                               │
  ├─ SSE connect ──────────▶ GET /api/agent/[id]/events    │
  │                        │   session.onEvent() ◀─────────│ session.subscribe()
  │◀── data: {...} ─────────│                               │
```

**Session browsing** (read-only): reads `.jsonl` files through SDK `SessionManager` helpers and `lib/session-reader.ts` — no AgentSession created.  
**Sending a message**: `startRpcSession()` in `lib/rpc-manager.ts` creates an AgentSession in-process.

Additional server-side subsystems share the same Next.js process but have separate state boundaries:

- **Rooms** coordinate multiple agent sessions through `room-store`, `room-coordinator`, and room SSE routes.
- **Harmony** uses the ordinary session and a desktop-authenticated gateway. Shared action contracts feed direct/scenario dispatch. HDC-connected devices allow control without app grants or one-use approvals; immutable HAP imports retain integrity checks. The manager owns leases/epochs and per-device queues; observation quality/geometry gate writes. Hypium runs in a packaged child worker; HDC retains discovery/media boundaries. Passive mirroring never installs, wakes or unlocks a phone. See `docs/harmony/architecture.md`.
- **Companion pets** keep imported sprite metadata in the companion store and serve runtime spritesheets through dedicated routes; desktop companion windows are separate renderer entry points.

---

## File Map

```
app/api/
  agent/                  session creation, commands, per-session SSE, running snapshots
  sessions/               list/read/mutate, context branches, export, duplicate/restore, flags
  rooms/                  room CRUD, coordinator input, and room event streams
  harmony/                device/config/state/action/frame/tree/vision APIs
  companion-pets/         pet catalog/import plus spritesheet serving
  git/                    status/diff/branches and stage/commit/push/revert mutations
  browser/                private headless browser state and screenshots
  files/, file-index/     allow-listed file reads and indexed workspace search
  cwd/, default-cwd/      cwd selection/validation and managed default workspaces
  models/, models-config/ model scope, provider catalogs, discovery, config, and tests
  auth/                   provider listing, API keys, OAuth/device-code login, logout
  extensions/             unified extension inventory and per-extension enable/disable
  plugins/, skills/       package/resource management, search, install, update checks
  prompts/, speech/       prompt optimization and local transcription
  worktrees/              git worktree list/create/remove
  health/, home/, project-info/, search/ supporting workspace endpoints

lib/
  rpc-manager.ts             public facade barrel for AgentSessionWrapper, registry, and startRpcSession
  rpc/                       modular RPC runtime: session-wrapper, session-bootstrap, registry, extension-ui-bridge, capability-controller, tool-permission-bridge, queue-tracker, runtime-activity-tracker, system-prompt-reloader, commands/*
  session-message-router.ts  session message/command dispatch; helpers under lib/session-router/
  session-router/            command/operation runner, queue mutations, and router error types
  model-stall-guard.ts       model request stall watchdog wrapped around streamSimple
  extension-config.ts        extension inventory, stable ids, load plan, and preferences
  first-party-extensions.ts  bundled extension descriptors and profile membership
  prompt-run-registry.ts     active prompt identity and terminal cleanup
  task-status.ts             normalized running/task snapshots
  session-reader.ts          read-only session loading, context building, and caches
  session-{path,flags,trash}.ts session lookup, metadata flags, and recoverable deletion
  room-store.ts              public facade barrel for room persistence; domain modules under lib/rooms/
  rooms/                     DAG-clean room storage, members, messages, tasks, and artifacts
  room-{coordinator,chat-routing,chat,types}.ts multi-agent room coordination and routing
  team-*.ts                  TeamRun contracts, event store, reducer, coordinator, and tool entry points
  team/                      TeamRun assignment, execution context, and room milestones
  harmony/                   runtime, device manager (+ manager/* controllers), HDC, artifact integrity/errors, UI tree, vision
  companion-pets.ts          public facade barrel for pet import/validation; modules under lib/companion/
  companion/                 pet manifest, sprite inspector, pet filesystem helpers, and pet installer
  companion-store.ts         companion persistence boundary
  companion.ts               active companion preferences/state helpers
  model-*.ts, provider-*.ts  model scope/policy/runtime/discovery and credential listing
  retry-settings.ts          global model retry/timeout settings read/write (`/api/models-config/retry`)
  status-duration.ts         compact clock formatting for running-status lines
  file-*.ts, path-security.ts allow-list, paths, editing, upload, indexing helpers
  git-*.ts, worktree.ts      git status/write helpers and project/worktree resolution
  api-types.ts, types.ts     API/shared UI types; pi-types.ts isolates SDK structural types
  i18n/                      typed registry, formatter, and en/zh-CN message catalogs
  rpc-*.ts                   task activity and headless extension UI adapters

components/
  AppShell.tsx              top-level layout, URL/project/tab state, workspace composition
  ChatWindow.tsx            chat rendering, session hook, and task-control registration
  ChatInput.tsx             composer orchestration; subcomponents & hooks under components/chat-input/
  MessageView.tsx           assistant/message orchestration; subcomponents under components/message-view/
  SessionSidebar.tsx        sidebar composition; details live under components/sidebar/
  Room*.tsx                 room navigation, settings, and multi-agent workspace
  room-team/                Team decision cards, run progress, task board, task details, and replan history
  Companion*.tsx            companion settings, pet renderer, and desktop companion window
  FileExplorer/FileViewer   allow-listed file navigation, editing, and previews (subcomponents under components/file-explorer/ and components/file-viewer/)
  Models/Extensions/Plugins/SkillsConfig model, extension, package, and skill settings (subcomponents under components/models-config/ and components/plugins-config/)
  workspace/                browser, command, change/review, search, and Harmony panels
  MarkdownBody/MermaidBlock markdown and diagram rendering

hooks/
  useAgentSession.ts       messages, streaming/SSE, forks, tree navigation, reconciliation
  useTaskStatus.ts         global running-task SSE/polling state
  useHarmonyLiveFrame.ts   Harmony frame/event polling and stability handling
  useCompanion*.ts         companion catalog and preference state
  useCommands.ts           slash-command discovery and execution state
  useI18n.tsx              locale context and typed message lookup
  useLocalDictation.ts     recording/transcription orchestration
  useBackground/useTheme/useFontPreferences appearance state
  useKeyboardShortcuts/useFocusTrap/useResizablePanel interaction/layout helpers
```

---

## Key Design Decisions & Traps

### AgentSession lifecycle (`lib/rpc-manager.ts`)
- One `AgentSessionWrapper` per session id, keyed in `globalThis.__piSessions`
- `globalThis` survives Next.js hot-reload; plain module-level Map does not
- Idle timeout: 10 minutes. Concurrent `startRpcSession()` calls share a single start Promise (`globalThis.__piStartLocks`)

### Extension inventory and toggles
- `lib/extension-config.ts` resolves Pi's first-party, user, project, and package extension paths before session construction. Disabled extensions are removed from the load plan, so their modules are not executed.
- Per-extension preferences live in `~/.pi/agent/piora/extensions.json`; ids are stable across first-party builds and package version updates. A user file cannot acquire a first-party id merely by copying its filename.
- `/api/extensions` and `components/ExtensionsConfig.tsx` expose the same resolved load plan used by session startup. Package-level filters remain managed by `/api/plugins`.
- Changing an extension invalidates the shared services cache. An idle current session uses `restart_extensions` to destroy its wrapper and rebuild from the new load plan; a busy session keeps running and applies the setting on its next restart.

### Fork must destroy the wrapper immediately
`AgentSession.fork()` **mutates the wrapper's inner state in-place** — after fork, `inner.sessionId` is the *new* session's id. If the wrapper stays alive in the registry under the old id, the next request gets the already-forked state and subsequent forks produce a corrupt `parentSession` chain.

**Fix**: `send("fork")` captures `newSessionId`, then calls `this.destroy()` before returning. The next request for the original session reloads a clean AgentSession from the original file.

### Two kinds of branching — don't confuse them
- **Fork** (Fork button on user message): creates a new independent `.jsonl` file. Shown as a child in the sidebar tree via `parentSession` header field.
- **In-session branch** (Continue button / SessionHistoryWorkbench): calls `navigate_tree` within the same file. Multiple entries share the same `parentId`. Switching between them calls `/api/sessions/[id]/context?leafId=`.

### Session files can be fully rewritten
`parentSession` in the header is **display metadata only** — has zero effect on chat content. Safe to `writeFileSync` the entire file (pi does this itself during migrations). Used when cascade-reparenting children on delete.

### ToolCall field normalization
Pi stores toolCall blocks as `{type:"toolCall", id, name, arguments}` but `ToolCallContent` uses `{toolCallId, toolName, input}`. `normalizeToolCalls()` in `lib/normalize.ts` handles this — called in both `session-reader.ts` (file load) and `ChatWindow.handleAgentEvent()` (streaming).

### Shell guard and model stall watchdog
- `extensions/piora-shell-guard.ts` intercepts mutable `tool_call` inputs for `bash`/`powershell`, preserving the original tools' shell path, command prefix, and metadata. An omitted `timeout` uses the saved `piora/shell-timeout.json` preference, then env `PIORA_SHELL_TIMEOUT_SECONDS`, then 1800s. The extension reads the preference for each new tool call, so existing sessions pick up changes. A conservative lexer checks actual executable/argument tokens for foreground server/watch and interactive commands; quoted search text and help/version queries are allowed. Explicit timeouts and background launches (`&`, `nohup`, `Start-Process`) are allowed; complex scripts still receive the default timeout.
- `lib/model-stall-guard.ts` wraps `services.modelRuntime.streamSimple` in `startRpcSession`. Each request snapshots the effective SettingsManager deadlines: request `timeoutMs`, then provider timeout, then HTTP idle timeout for the first event; HTTP idle timeout for later gaps. Zero disables the corresponding deadline. Only runtimes without SettingsManager fall back to `PIORA_MODEL_STALL_FIRST_EVENT_TIMEOUT_MS` / `PIORA_MODEL_STALL_IDLE_TIMEOUT_MS` (3/2 minutes). Timeout errors must say "timed out" and never "abort"/"cancel", so auto-retry and model fallback recognize them. User cancellation immediately settles as "aborted", including silent providers and disabled timeouts, and discards late provider events.
- The chat status line (`StatusPulse` in `ChatWindow`) shows per-phase elapsed time, `retryInfo`, and a no-progress hint driven by `activityClockRef` in `useAgentSession`; every message/tool/bash/compaction event refreshes that clock.
- `lib/retry-settings.ts` plus `/api/models-config/retry` expose pi's `retry.*` and `httpIdleTimeoutMs` global settings in Settings > General. Fields without SDK setters use the SDK's `globalSettings` + `markModified` + `save` bookkeeping. After saving, reload cached/live SettingsManagers and update the HTTP dispatcher; startup also reloads to cover concurrent construction. Project overrides remain effective. Existing streams retain their captured deadlines; subsequent requests/retries read refreshed settings. Leave `agent.maxRetryDelayMs` unset so its startup snapshot cannot override the SDK's per-request settings lookup. `lib/http-dispatcher.ts` reads the saved global HTTP idle timeout at startup and when proxy settings change.

### Agent tools and permissions

- The interactive terminal uses xterm.js + node-pty and is independent of the Agent's bash/powershell tools. `native-settings` in the shell store selects the default executable for new tabs; each existing tab retains its profile on restore. Windows auto-selection prefers bundled/installed PowerShell 7. The UI offers discovered shells through `GET /api/shell/native-settings` and passes an explicit executable when opening a tab with another shell.
- `TerminalSurface` fits and reflows once per animation frame during panel drags. PTY resize updates are throttled and coalesced into the latest size through the input queue; avoid trailing-only debounce, which leaves the viewport unchanged throughout a continuous drag.
Piora provides per-chat human approval, independent model review, and full-access modes. Settings > Conversation has a default-on tool approval switch; disabling it hides controls and bypasses approvals without overwriting saved modes. Re-enabling restores those modes. Ordinary extension questions still require user answers. Browser login handoffs silently reveal the browser and resume after observed sign-in completion; non-login confirmations remain explicit. The bundled `extensions/piora-browser.ts` registers a private headless browser tool backed by Playwright and an installed Edge/Chrome executable. The bundled `extensions/piora-shell-guard.ts` checks shell calls and supplies default timeouts through a `tool_call` hook without replacing configured tools (see above).

### Model defaults for new sessions
`GET /api/models`, model settings and session startup resolve the explicit choice in `<agentDir>/piora/default-model.json` first, then fall back to the first available model in channel/model display order. Model settings provide a “Set default” button; settings, the selector and the current model show the effective default badge. Hidden, removed or unavailable models cannot be effective defaults. Channel order is persisted in `<agentDir>/piora/provider-order.json`; custom model order follows the provider's model array. Legacy `settings.json`/launcher defaults do not opt users into an explicit choice. Existing sessions and explicit selections retain their model. `ModelsExperience` supports long-press channel reordering.

### Failed prompt history
Before admitting a new idle prompt, `omitFailedPromptHistory` appends SDK context omissions for prior turns whose final assistant ended in error. Raw history remains visible, while model routing, compaction and requests use the filtered projection across reloads. Do not run this cleanup during the same prompt's retry/fallback; successful retries and normal history must remain in context.

### Automatic model fallback
- Settings > Models exposes a global switch, disabled by default, persisted in `<agentDir>/piora/model-fallback.json` through `/api/models/fallback`.
- `lib/model-fallback.ts` handles provider availability failures (including 401/402/403/429/5xx) after SDK retries settle. It tries at most three distinct enabled, authenticated candidates per prompt, preserving image support and known context requirements. Context overflow remains the SDK compaction path; tool failures, invalid requests, refusals, and cancellation do not trigger model fallback.
- Recovery stays inside the same wrapper/PromptRun. An admitted prompt continues through `sendCustomMessage(..., { triggerTurn: true })`, retaining tool results instead of replaying the original user prompt. Every switch is recorded in the transcript, and `model_fallback` updates the UI selection. Only terminal failure emits `prompt_error`; the session router preserves its reason for scheduled-task history.
- Missing explicitly requested startup models may fall back only when the switch is enabled. Pinned Team profiles prohibit fallback both at provisioning and during execution. Failed model candidates are tracked only within the current prompt, never globally across sessions.

### `enabledModels` scoping
The `enabledModels` setting uses pi's `--models` syntax: minimatch globs against `provider/modelId` or a bare `modelId`, fuzzy matching for non-glob patterns, and an optional `:thinkingLevel` suffix. Never compare those patterns as literal strings — `lib/model-scope.ts` delegates to the SDK's `resolveModelScopeWithDiagnostics()` so pi-web and the TUI agree on the visible model list, and falls back to all available models when patterns resolve to nothing. `startRpcSession()` resolves that scope before creating an AgentSession and passes the selected initial model, thinking pin, and SDK-native `scopedModels` atomically; `GET /api/models` reuses the helper only for selector data, `thinkingLevelPins`, and `modelScopeWarnings` display.

### SSE reconnect on page refresh mid-stream
On `ChatWindow` mount, `GET /api/agent/[id]` is called. If `state.isStreaming === true`, SSE is reconnected automatically. `thinkingLevel` and `isCompacting` are also synced from this response.

### User submissions must survive cancellation and reload
- `useAgentSession` commits full original text and attachments to IndexedDB through `prompt-recovery` before network work. `ChatInput` clears the visible originating draft immediately, deferring its persisted replacement/deletion until recovery storage acknowledges the send; cancellation, ambiguous responses and storage failures must return `false`.
- A prompt's optional `onDurable` callback acknowledges that IndexedDB commit before network setup and releases deferred draft persistence. Failed sends restore an empty originating composer or its saved draft without overwriting newer input or another session. The pending recovery record remains until a disk-backed receipt confirms delivery.
- Every send carries a unique `clientPromptId`/idempotency key. History hydration merges unconfirmed recovery records. Never confirm by matching text, since identical messages can be distinct sends.
- The SDK can buffer messages before its first assistant response. UI tracked prompts persist their session file before admission; only IDs read from a disk-backed SessionManager confirm deletion of a local recovery copy, never SSE or an in-memory history response.
- UI command journals remain a durable send archive without automatic age/count deletion. `/api/sessions/[id]/submissions` exposes older sends that never reached model history, but the composer has no send-history button or archive popup. Automatic prompt recovery remains active. Recovery rows have no real entry ID and require distinct virtual row keys.
- Successful attachment-free UI slash commands may produce no SDK user message. Their disk-backed command journal entries confirm the exact idempotency key only after `completed`; session response cache signatures include journal changes. Other pending, failed, and cancelled sends keep their recovery copies.

### Compaction SSE events
Newer pi emits `compaction_start` / `compaction_end`; older versions emitted `auto_compaction_start` / `auto_compaction_end`. `handleAgentEvent` accepts both sets to keep `isCompacting` in sync. Manual compact is a blocking POST — the button stays disabled until the response returns.

### Running state polling + reconciliation
- The sidebar polls `/api/agent/running` every 2.5 seconds while the tab is visible and pauses polling in background tabs. The session-list response remains the initial fallback.
- `useAgentSession` treats per-session SSE as primary for chat events, opens it before each prompt, and closes it only after `prompt_done` plus server-idle settlement. Do not close on the first `agent_end`: retries, compaction, and extension-queued messages can continue the same logical prompt.
- While a run is active, `useAgentSession` periodically calls `GET /api/agent/[id]` and also reconciles on `visibilitychange`/`online`. This fixes missed terminal events from background tabs or half-open connections.
- Prompt runs use a monotonic run id; late SSE or slow reconciliation responses from an old run must be ignored so they cannot resurrect stale streaming bubbles.

### Worktrees and project grouping
- `lib/worktree.ts` resolves linked worktree top-levels back to the main repo `projectRoot`; `listAllSessions()` attaches that to each `SessionInfo` so all worktrees for one repo are grouped together in the sidebar.
- Worktree operations are served by `/api/worktrees` and guarded by the same allowed-root rules as `/api/files`.
- New worktrees are created under `<repoRoot>-worktrees/<sanitized-branch>`. Existing branches are reused; otherwise `git worktree add -b` creates the branch.
- Removing a dirty worktree returns `409` with `{ dirty: true }` so the UI can ask before retrying with `force`.
- Sessions whose cwd points at a removed worktree are inferred back into the main project instead of becoming a phantom project row.

### File access allow-list
- `/api/files` is intentionally not a general filesystem browser. Allowed roots come from session cwds, their resolved project roots, `~/pi-cwd-*`, and roots explicitly added with `allowFileRoot()`.
- `/api/cwd/validate`, `/api/default-cwd`, and `/api/worktrees` call `allowFileRoot()` when they make a new location browsable.

### Plugins and skills
- `/api/plugins` uses pi's `SettingsManager` + `DefaultPackageManager` for global/project package install, remove, update, enable, and disable. Disabling writes empty `extensions/skills/prompts/themes` arrays for that package entry.
- `/api/skills` uses `DefaultResourceLoader` so settings paths, package skills, and project `.agents/skills` are listed the same way the runtime sees them.
- Skill toggling edits only the `disable-model-invocation` frontmatter key on the target `SKILL.md`; keep that surgical so user formatting survives.
- `/api/skills/install` shells through `npx skills add ... --agent pi`; project installs run with the selected cwd.

### Auth and model config

- Explicit channel removal is stored in `<agentDir>/piora/removed-providers.json`, independently of credentials and the SDK's positive-only `enabledModels` scope. `resolveVisibleModels` excludes removed providers even after stale-scope fallback; model settings retain the exclusion when a provider is offline. The scope API's `remove-provider` / `restore-removed-provider` actions work for the last channel and external credentials without deleting auth. Removing a custom provider also records the exclusion to prevent a same-id built-in from reappearing; explicitly adding it again clears the exclusion. New prompts and model changes reject removed providers, while existing history remains readable.
- `ModelsConfig` combines models from `~/.pi/agent/models.json` with provider auth status from pi's `AuthStorage`/`ModelRegistry`.
- Provider listing is capability-driven, never id-driven: `lib/provider-listing.ts` decides membership from `auth.apiKey.login` / `auth.oauth` plus the stored credential type, so dual-auth providers (anthropic and github-copilot today — which providers declare both changes between SDK releases, so never assume it from an id) appear exactly once and never fall through both lists (#309). `lib/provider-listing-runtime.ts` adapts `ModelRuntime` to those pure helpers.
- auth.json holds **one** credential per provider and `ModelRuntime.logout()` deletes whichever it is. The delete routes therefore use `removeStoredCredentialIfType()` to compare and delete under the same file lock used by pi's auth storage. `ModelsConfig` also refreshes *both* provider lists after any auth change — refreshing one leaves a dual-auth provider rendered twice.
- OAuth/device-code/manual-code flows are streamed by `GET /api/auth/login/[provider]`; manual code responses POST back with a short-lived token stored in `globalThis.__piLoginCallbacks`.
- API-key routes store and remove keys through `AuthStorage`. Status endpoints must never return the raw key.
- The model test route is `app/api/models-config/test/route.ts`; `app/api/models/test/` is not a real route.

### Completion notifications
- Completion notifications are opt-in and stored in `localStorage` as `pi-completion-notifications-enabled`.
- The packaged Electron app sends a native Windows notification through a same-origin, main-frame-only IPC bridge. Browser mode falls back to the Web Notification API.
- Notification payloads contain only app-owned completion copy and an optional sanitized task title; chat text, tool output, and file contents are never forwarded.

### Exported session HTML
- `/api/sessions/[id]/export` delegates to pi's export helper, then patches recursive tree helpers in the generated HTML to iterative versions so very deep linear sessions do not overflow the browser call stack.

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`entryIds[]` in `SessionContext` is a parallel array to `messages[]` — maps each displayed message back to its `.jsonl` entry id, used for fork and navigate_tree calls.

---

## CSS Variables (`app/globals.css`)

```
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim
--accent --user-bg --tool-bg
--font-mono
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
