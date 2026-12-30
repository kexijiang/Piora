# 桌面自动化测试

### 已发布版本的安装升级与资料恢复

在 GitHub Actions 手动运行 **Verify a published Windows upgrade**，填入已发布的起始版本与目标版本标签。临时 Windows 环境会校验两个安装包的大小与 SHA-256，验证取消安装保留原进程、重试后就地升级，以及升级后旧聊天的完整段落和原文字节。两个标签相同时只检查取消安装。截图与结果保存在本次运行的 `installed-upgrade-evidence` 产物中。

用 `node scripts/run-desktop-e2e.mjs --scenario trash-restore` 验证五种窗口宽度下的回收站恢复。可用 `--executable` 指定已安装的 Piora，测试使用独立资料目录和合成会话。

本入口是 [#247](https://github.com/kexijiang/Piora/issues/247) 的首批基础设施：复用 Piora Dev 启动器，以 Playwright/CDP 操作真实 Electron 主窗口，并记录断言、截图和清理结果。它独立于 Intelligent UI。

默认 `settings-theme` 场景通过设置按钮打开外观界面，点击深色主题，核对实际页面主题与持久设置，刷新后再次核对，再切换浅色并重复验证。它没有模型调用，不需要供应商凭据，也不直接写入主题状态。另有 Windows 专用的 `stop-shell` / `stop-bash` 停止场景，使用本地模型响应夹具和真实 shell 进程，见下文。

## 浏览器预览与接管

`npm run test:desktop:e2e -- --scenario browser-activity-card --step-timeout-ms 120000` 使用独立配置、本地模型响应和陶艺课程测试页。它先确认「设置 → 实验室 → 在聊天中预览浏览器」默认开启，保持默认设置直接通过聊天发起任务。测试检查小窗与只读大图的像素、Esc 退出大图、原生标签身份、人工筛选、旧点击被拦截、交还后重读以及刷新后的文字摘要。报告中 `navigations` 应为 1，`resets` 应为 0。聊天窗口截图不含原生子视图，另看 `preview-native.png` 核对人工操作后的原页。用 `browser-settings` 验证首次默认开启、手动关闭后刷新仍关闭、重新开启后刷新仍开启。

后台浏览器的取图、跨域验证码与导航失效由 `node --test lib/browser/preview-playwright.test.mjs` 在本机无头浏览器中验证。外部模型、第三方网站和安装包仍需单独验收。

## Windows 内置浏览器菜单

`browser-menu` 用独立 Windows 配置验证网页操作、联系人、并发下载、历史、清理及重启。`browser-menu-appearance` 在真实窗口中保存菜单、导入、个人资料下拉、设置页和近期下载等截图，并实际选择有独立历史的测试资料。工作区合成图按原生控件的位置叠加同一时刻的聊天、网页和透明弹窗。个人资料全部由夹具生成，包含两项同名记录。`browser-menu-native` 操作系统文件选择器和 Windows 打印对话框，使用 Microsoft Print to PDF 和 Windows 自带的 PDF 渲染器检查打印专用样式。三种场景均可用 `--executable` 核对 CI 生成的桌面程序。手动启动安装包比较工作流时可同时选择 `browser_acceptance`，在隔离的 Windows 托管机检查安装后的程序。安装版场景实际显示主窗口，通过聊天右侧的工具菜单打开网页。工作流保存每项报告、资料菜单截图和失败画面。

`node scripts/test-desktop-browser-navigation.mjs` 使用独立 Electron 配置检查真实 Agent 在设备预览显示、收起和恢复后的点击。加 `--dpi=1.25` 或 `--dpi=1.5` 可在单个测试进程下核对相应显示比例与菜单定位。

加 `--tabs` 可用本地回环网页验证 24 个原生标签、常驻目标、固定页和表单保护、跨会话隔离、休眠唤醒、最近关闭、智能体重新读取页面与任务整理。此场景直接驱动桌面桥和浏览器控制器。标签管理按钮与设置交互由 `lib/browser-mode-browser.test.mjs`、`components/BrowserSettings.browser.test.mjs` 的浏览器夹具单独检查。

## 使用量月度与每日看板

`npm run test:desktop:e2e -- --scenario usage-dashboard --step-timeout-ms 120000` 在独立 profile 中准备合成会话文件，通过真实 Electron 设置界面与本地鉴权 API 验证月度聚合、日期切换、逐日下钻、分时用量、空数据、可选范围、刷新、键盘切换和重载，并保存明暗主题与窄视口截图。使用量接口不 mock，不调用模型、不复制用户会话或凭据。

合成用量的预期值及 API 读回结果分别保存在 `result.json` 与 `usage-evidence.json`。此场景不代表真实供应商计费、原生日历弹窗、历史夏令时变化或发布安装包验收。

同一场景使用额外合成会话，通过 UI 置顶、拖拽排序并验证新发现会话紧跟置顶行，以及“显示更多 → 收起会话 → 前 5 条 → 显示更多”的往返流程；当前会话位于前 5 条之外时也核对手动收起不会被列表刷新自动展开。新会话发现通过测试目录写入与刷新准备，不等同于发送新聊天提示词验收。

## 智能体与群聊

在 Windows 独立开发工作树中运行 `node scripts/run-desktop-e2e.mjs --scenario identity-agents --step-timeout-ms 65000 --timeout-ms 650000`。场景使用隔离的资料、群聊和项目目录，验证切换项目、选人建群、临时新建成员、两份私聊草稿刷新恢复、学习偏好、定时任务暂停、仅此群昵称与协作用量。它会向测试主窗口发送系统关闭消息，核对原生窗口已隐藏，再放行协作者并验证汇总仅落盘一次，最后通过再次启动同一份测试程序唤回窗口。

同一场景还会在私聊里切换智能体的默认模型，核对发送前的模型名称、刷新后的草稿、取消待生效选择后的原模型，以及生成期间修改资料后下一轮实际使用的模型。两个模型均由本地测试服务提供。

这里的模型响应和用量由本机脚本提供。测试会在定时任务首次写入成功后模拟一次响应丢失，通过界面重新提交，再检查本地只保留一项任务与一张会话卡片。场景使用真实 Electron 窗口、会话 SDK 与协作工具，不验证系统休眠、点击托盘图标或外部模型服务。

追加 `--executable 'C:\实际目录\Piora.exe'` 可核对 GitHub 构建的桌面程序。测试会检查隔离资料目录、调试端口进程的可执行文件路径和窗口归属，使用同一个程序和测试资料唤回窗口。报告需区分直接解出程序运行和实际执行安装器。

## 子代理委派

`node scripts/run-desktop-e2e.mjs --scenario subagents --timeout-ms 1200000 --step-timeout-ms 180000` 使用真实 Electron、SDK 和工具，以及本地脚本模型。场景核对总开关、独立模型选择、只读 Explore、并行子任务跨过旧 token 上限、后台通知、停止、禁用、重启和继续上下文。界面验证包括运行中的侧栏条目、聊天卡片里的历史、按需展开记录、独立调整详情宽度、中英文主题和窄窗口焦点。按 Esc 关闭详情后，直接按 Enter 应能重开同一项任务，再次关闭后原对话的草稿应保持不变。模型凭据与响应均为本地夹具。

使用 GitHub 构建的应用时加 `--executable 'C:\实际目录\Piora.exe'`，不启动开发服务器或本地打包。发布流水线先运行 NSIS 安装器，再对安装后的应用执行这一场景。报告的 `application: packaged` 表示运行发布程序。是否执行过安装器须由调用方安装日志证明，从安装包提取负载运行时必须如实注明。

独立资料目录只能隔离会话和应用设置。Windows 安装器仍可能更新当前用户日常使用的 Piora。用 `PIORA_COMPANION_UI_TEST=1` 启动的新版测试进程会禁用更新器，手动检查和定时安装都不会启动。测试脚本在首次启动前通过 `preparePackagedTestProfile` 向全新的测试目录写入关闭定时安装的设置，兼容尚未识别该限制的旧版。复用测试目录重启时沿用已有状态，避免重新初始化。旧版仍可能查询版本，请勿在测试窗口手动安装更新。

`subagents-real` 通过真实服务商验证两路委派、读写与命令验证、独立模型和继续上下文。先在 Piora 配置可用模型，再显式选择凭据来源与模型；只复制所选服务商的配置到独立 Agent 目录，结束清理复制的认证与模型配置，不复制个人聊天：

```powershell
$env:PIORA_SUBAGENT_REAL_AGENT_DIR = 'C:\实际 Agent 数据目录'
$env:PIORA_SUBAGENT_REAL_PARENT_MODEL = '主服务商/模型ID'
$env:PIORA_SUBAGENT_REAL_READER_MODEL = '读取服务商/模型ID'
node scripts/run-desktop-e2e.mjs --scenario subagents-real --executable 'C:\实际目录\Piora.exe' --timeout-ms 1800000 --step-timeout-ms 420000
```

未指定时默认读取 `~/.pi/agent`，主模型为 `deepseek/deepseek-flash`，读取模型为 `new-provider/qwen3.8-max`。桌面设置过自定义 Agent 目录时应使用该目录，`result.json` 记录本次采用的路径和模型。HTTP 200 仅证明服务商接受请求，完整验收还会核对子代理实际使用的工具、程序结果、轨迹隔离、用量与继续上下文。认证失败、模型执行不符或中断均记录为失败。

## 对话内容右键菜单

`node scripts/run-desktop-e2e.mjs --scenario chat-context-menu --step-timeout-ms 180000` 在隔离目录准备合成会话、中文文件名和带空格的目录，先读取会话接口完成开发冷编译，通过 UI 选择并刷新测试会话，再操作右键菜单，核对系统剪贴板中的路径和网页地址、失效文件提示、键盘操作及刷新后恢复。Windows 上还通过 Shell 的只读窗口枚举核对资源管理器的目录和选中文件，结束时只关闭本轮新建且仍显示测试目录的资源管理器窗口，并恢复运行前的剪贴板文本。

`chat-context-menu-evidence.json` 保存核对结果，截图与启动失败、复测记录沿用公共运行器。合成历史不代表真实模型生成，开发运行不代表发布安装包验收；无桌面桥的复制与降级、工具文件项、嵌套链接和窄视口由 `lib/chat-context-menu-browser.test.mjs` 的浏览器夹具覆盖。

## 长对话完整历史

`node scripts/run-desktop-e2e.mjs --scenario chat-history-full --step-timeout-ms 120000` 在独立 Agent 目录准备 120 轮合成聊天和一个上下文压缩点。通过真实 Electron 打开会话，滚动查看压缩前的长 Markdown 回复，并用全局搜索定位旧消息。场景还向本地模型夹具发送请求，在流式回复期间切回会话并滚动到最早的消息，再返回最新回复。使用同一 profile 重启后重新核对。`history-evidence.json` 记录历史条数和界面核对结果。真实模型和已安装版本需各自验收。

## 运行

`node scripts/run-desktop-e2e.mjs --scenario send-prediction-navigation --step-timeout-ms 180000 --timeout-ms 1800000` 使用合成 A/B 会话和本地模型夹具，通过真实输入框、发送按钮与侧栏验证发送后切换、晚到成功/失败、预测期间切换或手输，以及 Tab 仅采纳为可编辑草稿。只读接口预热用于避免开发冷编译消耗界面加载期限；请求归属、持久化和截图保存在运行产物中，不复制真实凭据。

`node scripts/run-desktop-e2e.mjs --scenario browser-session-navigation --step-timeout-ms 180000 --timeout-ms 1800000` 使用无账号本地网页验证切到已有对话、进入新对话时不弹空白浏览器，随后验证原页面恢复、手动打开及浏览器设置。两者均为开发桌面验收，不代表真实供应商、外部网站或发布安装包验证。

`node scripts/run-desktop-e2e.mjs --scenario workspace-issue-fixes --step-timeout-ms 180000 --timeout-ms 1200000` 复用右键菜单场景，再验证文件名引用的唯一定位/多候选选择、浏览器设置中的下载位置、实际下载文件与同名避让、立即切换目录、原生网页等宽字体、快捷键和站点缩放、面板拖拽及进程重启后的配置。使用合成历史和两个 loopback 站点；只读 API、磁盘文件和 CDP 字体信息用于核对，功能操作通过 UI 完成。系统“另存为”对话框的手动选择、报告者的 JupyterLab/CodeHub、真实模型和安装包均不计入此场景。

在专用 worktree 安装锁文件依赖，使用 Node.js 22.19.0 或仓库支持的更新版本：

```powershell
npm ci
npm run test:desktop:e2e
```

命令会打开可见的 Piora Dev 窗口。不要在测试期间手动操作这个窗口。首次运行前需准备锁文件指定的 Electron 运行时，启动时需要等待 Next 冷编译。默认整次运行期限为 10 分钟。测试编译开发所需的 worker 和桌面代码，不运行 `next build`，不生成发布安装包。

```powershell
npm run test:desktop:e2e -- --list
npm run test:desktop:e2e -- --scenario settings-theme --timeout-ms 600000 --step-timeout-ms 30000
```

默认从操作系统分配空闲应用与 CDP 端口。需要固定端口时使用 `--port 30241 --debug-port 9322`，占用时失败，不接管已有服务。`--timeout-ms` 覆盖准备、启动和场景；`--step-timeout-ms` 控制常规定位、导航和条件等待。超时后还会执行有界清理，因此进程总耗时可能略超期限。

当前支持中英文界面；原生系统对话框、其他语言、真实模型及发布包不在默认主题场景范围内。子代理真实模型及发布程序须使用上述对应入口单独记录。Windows 实机结果和尚未执行的平台范围应在提交/PR 中如实记录。

每轮执行结果、失败及复测边界记录在该轮 `.verification/desktop-e2e-*` 报告中；历史验证记录可从 Git 历史查阅。

## 隔离与退出

每次运行创建 `.verification/desktop-e2e-<随机编号>/`，其中包含独立的 Electron profile、Pi agent 目录、Next 输出和临时 tsconfig。默认场景不会复制本机模型配置、认证文件或个人会话；仅显式选择 `subagents-real` 时按上文复制所选服务商配置并在结束时清理。子进程环境只继承运行所需的系统变量，不继承供应商密钥、Node 注入选项及外部 Pi 路径覆盖；设置 `PI_OFFLINE=1` 防止 SDK 自动下载缺失的 fd/rg，显式配置的真实模型调用仍可进行，这不代表应用所有后台网络均被拦截。

开发桌面场景启动前会确认本地 Electron 可执行文件，缺失时报告配置错误。可以通过 `--electron-dist` 指向已有的运行时目录。独立场景的 Next.js 启动等待时间随 `--step-timeout-ms` 调整，最短 60 秒，最长 300 秒。

同一 checkout 的测试运行器使用独占锁，拒绝并行运行。桌面 TypeScript 输出及开发预处理仍由原启动器管理，因此**不要在同一 checkout 同时运行普通 `dev:desktop`**；多个开发任务分别使用 worktree。这一首版不承诺同一 checkout 内任意开发进程的并发隔离。

成功、失败及 Ctrl+C/SIGTERM 中断都会清理本次创建的进程与 CDP 连接，核对两个测试端口已关闭，清理全部成功后释放锁。清理失败使整次结果失败并保留锁，报告中记录 `lockRetained: true`；已完成的步骤不能覆盖这个失败。强制结束测试运行器、机器断电等无法执行 finally 的情况也可能留下锁或进程。此时先检查 `.verification/desktop-e2e.lock/owner.json` 中的 PID 与运行记录，确认所属进程已停止后再移除这个锁目录；不要关闭其他任务的进程。

测试 profile、合成数据和诊断结果保留在本机供排查，不自动提交或上传。新增场景只能使用可公开的测试数据；截图与页面错误也可能含业务内容，分享前应检查。

## 查看结果与验证失败路径

命令最后打印状态、结果目录和失败步骤。退出码：通过为 0，失败为 1，正常处理的用户中断为 130；清理失败仍为 1。每次运行使用新目录，不用重跑结果覆盖失败。

| 文件 | 用途 |
| --- | --- |
| `result.json` | 场景、平台、Node、Git 提交与工作树变更、范围、逐步耗时、失败、页面错误、清理结果 |
| `report.md` | 简短可读摘要，明确已覆盖与未覆盖范围 |
| `progress.json` | 当前执行步骤；运行尚未结束时可读取 |
| `desktop.log` | 开发准备、Next、桌面编译与 Electron 的输出 |
| `dark.png`、`light-restored.png` | 通过场景的关键截图 |
| `failure.png` | 已获得可用窗口时的失败截图；启动阶段可能无法截图 |

结果中的 `mode: no-model` 表示没有调用模型，不代表真实模型验收。页面截图只是证据之一，场景还核对 DOM、radio 选中状态和 localStorage；不能以截图生成、页面无异常或 HTTP 200 代替业务断言。

可故意在一个已执行的步骤后失败，以核对报告和清理：

```powershell
npm run test:desktop:e2e -- --fail-at theme-dark
```

此命令应非零退出，报告包含 `Intentional failure` 和失败截图；它是失败机制检查，不能作为功能通过记录。不存在的步骤名称也会失败。

## 增加场景

### Harmony 真机投屏

在独立 worktree 连接已完成 USB 调试授权的鸿蒙手机：

```powershell
$env:PIORA_MIRROR_TEST_HDC = '实际 SDK 目录\toolchains\hdc.exe'
$env:PIORA_MIRROR_TEST_SERIAL = '实际设备序列号'
npm run test:desktop:e2e -- --scenario harmony-mirror --timeout-ms 1200000 --step-timeout-ms 150000
```

该场景通过真实 UI 打开浮窗、重新加载 Worker、保存截图、开始录屏、交接到侧栏、停止保存 MP4 和关闭投屏。使用独立 profile、媒体目录以及真实 Next、Electron、鉴权网关和 HDC；核对实际绘制统计、产物落盘，并断言观看和录屏没有请求手机控制权或发送输入。首次冷编译可能持续数分钟。不会复制模型凭据，也不会自动解锁手机。

`worker-observations.json`、`media-evidence.json` 和截图保留诊断证据。此场景验证功能链路；它不替代持续 FPS / 延迟、触控注入或发布包验收。性能脚本和已知边界见 [投屏重写验收记录](harmony/mirror-rewrite-2026-11-07.md)。

已授权操作手机时，额外设置 `$env:PIORA_MIRROR_TEST_INPUT = 'true'` 可启用真机输入验收。该模式在手机浏览器打开仅监听 loopback 的测试页面，经投屏 UI 点击、输入中文、滚轮与拖动，由手机页面的真实事件回传核对；同时检查缩放、置顶、返回浮窗后的交接和 30 个一秒左右统计窗口均至少绘制 60 FPS。滚轮惯性结束后再独立验证拖动，文字到达手机与服务端校验完成分别等待。不会自动解除机主锁屏。`phone-forward.json` 记录测试创建的反向转发，结束用 `fport rm` 删除并重新枚举确认；保留 `phone-input-observations.json`、`mirror-input-dispatch.json` 和 `application-video-statistics.json`，失败样本同样保留。未设置此选项时仍只验证被动观看和媒体操作。

场景先通过 UI 分别打开浮窗和侧栏，让开发模式完成两种展示入口的编译，再测试录像交接；这不计入发布包冷启动验收。真实旋转和受控采集断流可另外运行 `node scripts/verify-harmony-mirror-lifecycle.mjs --hdc="实际路径" --serial=实际序列号`。它使用生产 Worker 与真实原生采集，在独立 Electron 中验证横竖屏与重连，恢复原方向并清理自己创建的资源，不代表物理拔插或 Next 鉴权链路测试。

### 随身舱开发编译回归

`node scripts/run-desktop-e2e.mjs --scenario companion-panel --step-timeout-ms 120000` 通过 `Ctrl+Space` 打开真实开发桌面随身舱，拖动待办手柄并刷新核对保存的顺序，再验证 Turbopack 下剪贴板共享模块的加载与刷新。场景使用隔离的配置、端口、输出目录和合成数据，覆盖无需模型的桌面交互。

### DSH Pet 桌面扩展

`node scripts/run-desktop-e2e.mjs --scenario desktop-extensions` 验证独立设置入口、无项目时的安装入口、默认开关、受限 IPC 和桌面认证的任务快照接口，不下载插件、不调用模型。原版插件安装和原生窗口 smoke 使用 `node scripts/verify-dsh-pet.mjs`，详见 [DSH Pet](dsh-pet.md)。

### Shell 停止回归（Windows）

```powershell
npm run test:desktop:e2e -- --scenario stop-shell
npm run test:desktop:e2e -- --scenario stop-bash
```

`stop-shell` 使用 PowerShell `Start-Sleep -Seconds 30`，`stop-bash` 使用 Git Bash 的 `sleep 30`。两者在隔离目录配置仅监听 loopback 的模型响应夹具，不复制用户凭据；模型响应固定生成工具调用。聊天发送、真实 SDK shell 工具、Stop 点击、取消接口及进程终止均不 mock。报告明确标注 `local-model-fixture`，不代表真实模型服务验收。

测试等待 PID 标记后才点击 Stop，并在运行器清理之前观察实际进程。Bash 使用 Windows 原生 PID，另取发送前后的 `sleep.exe` 差集；必须恰好出现一个新 sleep 进程，否则失败而不猜测归属。因此运行该场景时不要并行启动其他 sleep 命令。测试不主动结束这些 PID，以免清理掩盖取消失败；命令自身限制为 30 秒。

`stop-evidence.json` 记录取消请求/回执、进程存活、按钮状态与服务端状态。如果发送按钮恢复后进程仍存活超过 3 秒，会额外保存 `false-idle.png` 和同期服务端快照。3 秒内未退出是失败，即使 30 秒后自然退出也不能算通过。

场景文件位于 `scripts/desktop-e2e/scenarios/`，通过 `scripts/run-desktop-e2e.mjs` 显式登记；不从外部路径加载任意脚本。参考 `settings-theme.mjs`：

```js
export const example = {
  id: 'example',
  scope: '说明真实执行的链路',
  coverage: ['被验证的操作和结果'],
  limits: ['没有覆盖的能力'],
  async run({ page, step, waitUntil, reload, screenshot, signal }) {
    await step('change-setting', async () => {
      signal.throwIfAborted();
      // 示例：已通过 UI 打开外观设置的英文界面。
      await page.getByRole('radio', { name: 'Dark', exact: true }).click();
      await waitUntil(async () => await page.locator('html').getAttribute('data-theme') === 'dark', '深色主题生效');
    });
    await step('restore', async () => {
      await reload();
      // 在这里断言恢复后的值，而不是只等待刷新完成。
      await screenshot('restored.png');
    });
  },
};
```

使用可访问角色、标签或已有稳定属性定位，避免依赖动态标题和层层 CSS 结构。通过可观察条件等待，避免固定 sleep。模型生成、保存、审批等各功能自己的流程与业务期望放在场景内，不放进通用生命周期。需要接口准备数据或读取落盘状态时，应在 `scope`、`coverage` 和报告中标清；正在验证的用户操作不能用直接调用接口替代。

快速生命周期检查：

```powershell
node --test lib/desktop-e2e.test.mjs
```

该文件覆盖环境过滤、锁与端口冲突、进程终止、超时、中断、断言失败、启动失败、延迟资源获取、清理失败和报告状态；其中的生命周期适配器是测试夹具，不计为真实 Electron 场景通过。

## 后续范围

当前 PR 仅交付公共生命周期与一个非 Intelligent UI 桌面场景，不关闭 #247。待后续补充通用聊天操作、可控模型响应夹具、按需真实模型模式及预算、更多权限/文件场景、trace、自动重连和平台矩阵。首次引导由运行器正常跳过；本场景中的刷新验证也覆盖同一 profile 已完成引导后的入口，不等于跨进程重启恢复已验收。

真实模型接入后需明确记录实际模型、请求和失败，并遵守场景指定的模型和预算。语义、原生系统、硬件和发布包分别验收。CI 集成按项目安排另行处理，本次不修改工作流，也不把这个入口加入每次默认全量运行。


### 浏览器跨对话与重启登录保持

`npm run test:desktop:e2e -- --scenario browser-persistence --step-timeout-ms 180000` 使用两条独立准备的合成会话和仅监听 loopback 的测试站点。选中对话、打开浏览器、地址导航、登录及保存站点数据均通过真实 UI 执行；读取存储和会话绑定仅用于核对结果。测试不调用模型，也不复制真实浏览器 profile 或网站凭据。

场景核对两个对话均默认独立登录，分别在首次导航前从浏览器配置界面选择共享登录。先在对话 A 登录并写入站点数据，再在对话 B 核对 HttpOnly 会话 cookie、localStorage 和 IndexedDB。确认测试 profile 中的加密 cookie 快照已写入后，运行器终止本次拥有的开发进程树，保留测试 profile 再启动，核对共享登录选择和三项站点数据。该重启是受控进程终止，不代表正常菜单退出、系统注销或突然断电。

`browser-persistence-evidence.json` 记录各阶段的合成数据核对；`result.json` 记录启动和重启 PID、每一步及清理结果。首个启动失败、重测和通过分别保留；没有运行到的阶段不能算通过。本场景不验证原 issue #275 的特定网站、企业 SSO、远端模型操控或发布包。特定网站复现需要单独记录是否为服务端过期、主动注销或身份策略导致。

## 浏览器登录自动继续

`npm run test:desktop:e2e -- --scenario browser-login` 使用隔离的真实 Electron 开发窗口、本地确定性模型和本地测试站点。场景验证进入站点的单次工具批准、自动显示浏览器，以及用户在原生页面登录或提交表单后自动恢复。它还检查普通点击时继续等待、手动继续按钮已移除，以及设置和新对话的相关入口。模型和凭据均为合成夹具。真实模型、第三方账号、SSO、后台 Playwright 和安装包需单独验收。产物和失败清理由同一生命周期入口管理。

### Agent 浏览器上传

`npm run test:desktop:e2e -- --scenario browser-upload --timeout-ms 1200000 --step-timeout-ms 240000` 在隔离的 Electron 开发窗口中，通过聊天输入框分别发送内置浏览器和后台浏览器的上传任务。夹具预建会话并等待真实 Agent 事件流握手，避免首次开发编译占满聊天的连接时限。模型和接收站点都只监听本机，工具确认仅在测试配置中关闭。接收端逐项核对隐藏文件控件和动态选择按钮提交的文件名与内容。运行报告会记录两个浏览器模式的回执和时长。

## Plan / Goal 工作流

```powershell
node scripts/run-desktop-e2e.mjs --scenario plan-goal --timeout-ms 1200000 --step-timeout-ms 180000
```

`plan-goal` 使用仅监听 loopback 的 OpenAI-compatible 确定性响应服务和独立 Pi agent 配置。为避免开发模式冷编译耗尽聊天事件流连接时限，场景先通过 API 创建独立的预热会话并等待 SSE 握手。实际 Plan 和 Goal 由 UI 新建和操作。场景确认实验室功能默认开启、新任务仍使用 Agent，并通过「设置 → 实验室」验证关闭和重新开启。聊天发送、模式选择、计划修改和确认、预算调整、暂停、恢复及取消都通过真实 Electron UI 完成。读取配置和工作流 API 以及合成文件用于核对结果。模型会在规划阶段尝试写入合成文件，测试要求该文件仍然不存在。确认计划后，真实 SDK 应写入另一个合成文件。

Goal 场景验证两轮预算停止、只增加预算不会自动恢复、用户恢复后证据记录、暂停后的刷新恢复、取消及进程重启。暂停和重启期间本地模型挂起实际请求，测试核对请求连接被取消；没有使用接口直接伪造工作流状态。重启沿用同一隔离 profile，恢复前要求目标已暂停且没有新模型请求。原始计划版本与后续历史也在结果中核对。

实验室关闭场景在执行中通过设置开关关闭功能，确认历史保留、暂停与取消仍可用、继续与预算操作不可用，新任务也不再显示选择器；重新开启不能自动恢复。另一挂起请求由夹具明确返回普通响应，以核对 Goal 在当前轮结束后停为 `paused` / `laboratory_disabled`，没有下一轮模型请求，只有重新开启并点击继续才会恢复。

`workflow-evidence.json` 保存合成模型请求、工具调用、UI 触发的请求和只读状态观察。模型语义及“证据”是刻意构造的夹具，因此本场景只证明工作流契约与实际 UI/SDK 链路，不代表真实模型完成任意用户目标、任意 MCP 工具安全性、其他平台或发布安装包验收。各轮实际结果见对应 `.verification/desktop-e2e-*`，新增场景本身不代表已经通过。
