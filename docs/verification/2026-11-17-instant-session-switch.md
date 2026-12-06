# 会话即时切换验证记录

日期：2026-11-17（Asia/Shanghai）。分支：`codex/instant-session-switch-20261117`，基于 `origin/main` 的 `3ce37489`。修改位于独立 worktree `F:\Piora-worktrees\instant-session-switch-20261117`，原 checkout 的运行状态文案改动未动。

## 问题与修复

原选择回调先等待会话记录和运行状态，成功后才更新选中项、URL 和聊天组件。将两个请求挂起时，新增的同步切换测试在原实现上失败，选中项仍是旧会话。

- 选择回调现在同步切换，数据加载由目标聊天组件负责。连续点击、搜索定位和跨项目切换保持一致。
- 加载和错误状态只占用历史区，真实输入框始终挂载；加载期间可写草稿，发送暂不可用。首次打开使用无闪烁动画的静态占位；错误支持原地重试。
- 完成的缓存不再在离开时无条件删除，仍受原有 30 秒有效期和 16 MiB 上限约束。兼容侧栏版本稍落后于服务器响应的情况。活跃会话及历史分支、消息和模型更新使旧快照失效；仍存活的会话在后台重新核对记录。
- 取消离开会话时未完成的加载和运行状态读取，迟到响应不能重连旧会话。检查响应中的会话身份，缺失和异常响应不会显示成空会话。
- 首帧采用侧栏已知的运行状态，避免预取命中的运行会话先显示为已完成；服务器返回空闲时清除过期提示。

## 已执行的检查

| 检查 | 结果 |
| --- | --- |
| `components/AppShellProjectSwitch.test.mjs`、`lib/session-prefetch.test.mjs`、`lib/session-switch-performance.test.mjs`、`components/ChatWindow.performance.test.mjs` | 34 项通过 |
| `hooks/useAgentSession.test.mjs` 中加载、恢复、取消、历史切换、异常响应及初始运行状态相关测试 | 11 项通过 |
| `components/AppShellSessionSelection.browser.test.mjs` | 通过；真实侧栏组件，覆盖跨项目、独立聊天、worktree 及延迟确认 |
| `components/SessionSwitch.browser.test.mjs` | 通过；真实 ChatWindow、ChatInput 和会话 hook，采用合成 API 响应 |
| `tsc --noEmit --incremental --tsBuildInfoFile .verification/session-switch.tsbuildinfo` | 通过 |
| 所有修改的 TS/TSX 与测试文件的定向 ESLint | 通过 |
| `npm run changelog:check`、`git diff --check` | 通过 |

浏览器最终产物：`.verification/session-switch-20261117-1794886273357/`。亮色、暗色、冷加载、运行中会话、错误和重试截图均保留。

在请求被人为挂起期间，通过 UI 点击即可看到新标题、选中项、URL 和目标输入框；旧会话内容没有冒充目标内容。连续 A → B → C 切换后，再放行 B 的历史及运行状态，界面仍是 C。C 的记录加载前后是同一个 textarea，位置、宽度和高度变化不超过 1 px；加载期间写入的草稿保留。A 的缓存返回没有再次显示加载占位。预取命中的运行会话在状态请求被挂起时保持展开，失败重试同样保留输入框节点和草稿。

逐帧样本共 113 帧：输入框缺失 0 帧，既无目标内容又无静态占位的空白帧 0 帧；运行会话有正文的 21 帧中，错误折叠为结束状态 0 帧。此数据来自浏览器组件夹具，不代表已安装桌面的端到端延迟测量。

## 初次失败与复测

- 修复前的即时选择回归测试按预期失败，证明网络等待阻塞了选中状态。
- 首轮类型检查和浏览器编译缺少新 worktree 的生成品牌模块；执行 `npm run brand:prepare` 后复测通过。
- 首轮组合检查 115 项中 112 项通过，3 项因测试夹具缺少新增依赖而失败。同步夹具并保留原有断言后，相关恢复、历史和取消测试通过。
- 浏览器新增焦点断言最初调用了不存在的 `Locator.isFocused`；改用实际 DOM 的 `document.activeElement` 核对后，完整场景复测通过。
- 更新说明片段初次缺少规定的项目符号，补齐后校验通过。

## 验证边界

复用本机 `F:\Piora\node_modules`，生成该 worktree 的品牌资源；未重新执行 `npm ci`。未运行全量测试、完整 CI、真实模型、Electron 桌面场景或已安装发布包验收。未执行 `next build`，未本地打包，未推送或发布。
