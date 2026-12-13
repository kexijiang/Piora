# Piora 工作室验证指南

[使用指南](./guide.md) · [桌面自动化框架](../desktop-automated-testing.md) · [实施计划](./plan.md)

## 如何复现

在已安装依赖的独立工作树中运行。使用 Windows、Node.js 22.19 或更新版本、仓库对应的 Electron。先退出同一目录中启动的开发桌面。不要让交互式开发、桌面场景和全仓测试同时写入同一份测试夹具。运行期间无需生产构建或本地打包。

```powershell
node --test --test-concurrency=1 "lib/studio/*.test.mjs"
npm run typecheck
npm run lint
node scripts/run-tests.mjs --check-ownership
npm run licenses:check
npm run changelog:check
git diff --check
```

全仓回归使用 `npm test`。分批核对各组的通过、失败、跳过和取消数量。使用干净的进程环境，避免外层 `PI_CODING_AGENT_DIR` 指向用户数据而干扰临时目录测试。

独立桌面示例命令如下。将 `studio` 换成下表的场景名称，逐项运行。

```powershell
npm run test:desktop:e2e -- --scenario studio --timeout-ms 900000 --step-timeout-ms 65000
```

桌面测试由 [入口脚本](../../scripts/run-desktop-e2e.mjs) 调用 [各场景](../../scripts/desktop-e2e/scenarios/)。通过真实界面操作，使用独立的数据目录、Next 输出和端口。事先准备的项目、文档、对话和模型均为测试数据。读取接口和 SQLite 用来交叉核对结果。

## 应检查的结果

| 场景 | 核心动作和断言 | 条件 |
| --- | --- | --- |
| `studio-start` | 直接打开工作室，键盘创建应用，退出重启后找回 | 独立配置，首启路径 |
| `studio` | 写作台账，2,400 字计 84 元，改成 2,500 字后重算 87.5 元。检查文件导出、资料和恢复 | Windows 保存对话框 |
| `studio-flow` | 从聊天提取可见文字，关联项目并刷新资料。校验失败后只重试当前步，重启仍可答复，文件变化触发真实任务 | 只有项目和原会话是预置数据 |
| `studio-interface` | 空白应用、参数引用、草稿重载、固定与快捷键、选中原文引用回聊天、深色英语、窄屏和返回位置 | 窄屏通过 Electron 视口模拟 |
| `studio-data` | 条件分支、跳过、看板拖动和选择控件、无效导入不落盘、去重、重载后撤销 | 本机执行 |
| `studio-calendar` | 日期表单、改期和撤销、选定列显示在今天、重载、完成和关闭日程 | 预置日期以当前电脑为准，无通知 |
| `studio-handoff` | 从一个应用把内容交给另一个应用，确认前不运行。模拟提交成功后丢失回执，重载只找回同一次运行，保留普通草稿和关联 | 只有指定请求的前端回执被丢弃 |
| `studio-relay` | 手动交接转为规则，连续登记两章，桌面重启后修改第一条、核对第二条，再授权本地自动写入第三条，归档来源后规则暂停 | 本机应用，模拟章节数据 |
| `studio-table` | 从多工作表文件建应用，隐藏数据不进入表格，保留编号、日期、数字，筛选后导出工作簿，清理时核对影响范围 | 预置 Excel，Windows 保存对话框 |
| `studio-documents` | 批量读取 DOCX、XLSX、PDF 和一个不支持的文件，核对来源、失配编号、排版、导出、原文改变和删除 | 本机固定回复，Windows 保存对话框 |
| `studio-model` | 生成与改写草稿、角色选模、预算暂停、取消与用量。打开原执行会话，通过桌面批准 PowerShell，运行隔离项目中的 Node 测试并核验实际证据 | 模型回复由本机服务提供，SDK、工具审批与命令实际执行 |
| `studio-android` | 桌面选择授权范围，手机发起、答复和查看结果，桌面核对记录，断开并验证旧连接失效 | 已授权 USB 的 Android 与 Chrome |
| `studio-android-picker` | 在同一流程中使用 Windows 文件选择器指定 Android SDK 的 adb | 同上，另需 Win32 对话框 |

### 手机场景

仅在使用者允许的设备上运行。连接一部已授权的 Android，设置 `PIORA_STUDIO_ADB` 为 Android SDK 中 adb 的绝对路径，`PIORA_STUDIO_DEVICE` 为该设备的序列号。场景通过 USB 打开测试专用的本机页面。自动化只连接本次新开的精确地址。结束后核对页面关闭、授权失效、本次临时转发清理。请勿公开配对码、浏览器调试信息、窗口日志或整个测试目录。

这些场景没有验证鸿蒙实机，也没有确认局域网证书在其他手机上的信任体验。鸿蒙步骤通过读取本机已有的场景记录验证结果，需要另行用 HDC 连接的目标设备做实机验收。

### 模型与文件

本机模型服务用于确定性地返回合法和非法的结果、错误引用、工具请求以及已知用量。它可以验证调用、费用估算和校验路径，无法证明在线模型的生成质量、实际账单和服务稳定性。请勿把真实凭据加入测试夹具。

桌面导出的 DOCX 和 XLSX 应直接核对文件内容、类型、关系和工作簿汇总。可以独立使用 Open XML SDK 检查文档结构。仍需单独确认目标 Office 客户端的分页、字体及打印效果。

## 证据与复测

每轮桌面执行独立保留在 `.verification/desktop-e2e-*`。从 `result.json` 读取本轮场景、完成时间、各步骤状态、清理错误与范围，从 `report.md` 阅读摘要。未完成时检查 `progress.json` 和桌面日志。中断和失败目录不复用。修复后重新执行，检查新目录中的断言和截图。导出的样例同样放在场景目录中。

版本验证应同时记录提交号、未提交修改及实测环境。开发桌面、单元测试、云端 CI、正式安装程序和真实设备分别验收。
