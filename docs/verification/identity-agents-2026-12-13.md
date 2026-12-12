# Piora 独立智能体与群聊验收

2026 年 12 月 13 日 · Windows 开发版

## 上手体验

1. 从侧栏进入「智能体」。点击头像或名字即可开始私聊。选中项目时会沿用该工作目录，也可以切换文件夹或选择「不关联项目」。
2. 点「新建群聊」，选阿码和小审，点「发起群聊」。缺少人选时可直接新建，只需填写名字。搜索结果唯一时按 Enter 选中，方向键可切换人选，按 Esc 先清除搜索。原有的模板、会话和角色配置保留在「高级建群」。
3. 在阿码的私聊发送“以后审查先列风险”。回答结束后打开「记忆已更新」，检查适用范围和来源。可以修改这条记忆、缩小范围，或让阿码忘记它。删除长期记忆会保留原始聊天记录。
4. 在群聊「成员」中给小审单独设置昵称或模型。编辑智能体资料后检查已跟随的字段，再逐项恢复本群设置。既有消息保留发送时记录的名字和头像，进行中的任务等空闲再应用新配置。
5. 对需要分工的任务直接描述目标。私聊中同一轮相邻的多人复核收进一张卡片。展开后可分别查看任务。群聊保留发言人和协作明细，在「成员」查看用量。临时专家可另存为长期智能体。
6. 点私聊顶部姓名，在「定时任务」填写任务说明。默认每天当地时间 9 点，可改频率、暂停、恢复或进入详情。关窗后保持 Piora 在托盘运行，并保持电脑唤醒。

## 设计边界

| 范围 | 行为 |
| --- | --- |
| 智能体资料 | 本机的 `<agentDir>/piora/identities/directory.json` 记录稳定编号、资料版本、私聊关联和记忆。推荐人选首次使用时保存。归档会保留已有会话。旧群成员可主动另存，不按同名绑定。 |
| 私聊和群聊 | 每位智能体在每个工作目录单独建立会话。相同仓库的工作树可共用项目约定，私聊、草稿和执行目录分开。群聊成员使用独立的群内会话。 |
| 自动学习 | 本地规则识别部分明确的长期偏好、成功的项目检查和一周内同一私聊中两次独立的回答风格纠正。第一次短期观察只记录摘要指纹、来源指纹与时间。默认不发起额外模型调用。 |
| 记忆检索 | 用户、智能体、项目、当前群聊和当前私聊分别筛选，再按相关性排序。任务进度和工具结果保存在相应任务记录里。未知内容仅在明确要求记住时保留于原对话。可关闭学习、手动编辑或删除，修订号和来源指纹阻止过期写回。 |
| 协作 | 模型决定是否分工，可选择已有同伴或临时专家。临时协助使用本次工作目录与工具限制，不自动加载对方私聊，不增加正式群成员。支持停止和重复派工检查。全局显式关闭子代理时优先遵从该设置。 |
| 用量 | 协作限制针对同一委托的派工、并发和已记录用量。渠道缺少费用时显示费用未知或部分已知。模型可能在一次调用中超过剩余额度，界面不保证账单硬上限。 |
| 后台恢复 | 依赖 Piora 进程。重新启动时核对调度记录与命令回执，只恢复近期、未开始且配置仍有效的任务。结果不确定时提示核对，避免重新执行可能已经生效的操作。错过多个定时间隔会合并补做。 |

## 验证记录

- 相关测试共 446 项，覆盖智能体、群聊、团队调度、子代理、自动化、桌面测试入口、消息展示和历史恢复。实际运行命令见下方。
- 选人窗口的 7 项浏览器测试另行重跑。覆盖输入法组合事件、键盘选择、355 像素窄窗、保存后勾选、失败重试和草稿保留。该轮计入同一套测试范围。
- TypeScript 无输出检查、改动范围的 ESLint 和 `git diff --check` 均通过。
- Windows 桌面场景通过。使用隔离的开发工作树、独立资料、独立端口和本机脚本模型。通过原生窗口可见性验证关窗，等待汇总落盘后重新启动同一程序唤回。核对私聊和群聊各两项委托、独立任务编号、已记录用量、成员数量，以及没有把旧私聊记忆自动交给临时协作者。
- 在桌面界面新建、修改、忘记一条仅当前私聊可用的记忆，验证另一条偏好仍然保留。在首次保存定时任务成功后模拟丢失响应，重新提交并暂停，核对磁盘中只有一项任务和一张任务卡片。
- 调度时间推进、异常中断、恢复与重复送达使用模拟时钟或路由回执。未覆盖线上模型的自主决策质量、真实供应商计费、系统休眠、点击托盘菜单、发布安装包或其他操作系统。尚未开展用户研究和竞品对照测试。

```powershell
node --test --test-concurrency=2 lib/identities/*.test.mjs lib/room-*.test.mjs lib/rooms/*.test.mjs lib/team-*.test.mjs lib/subagent*.test.mjs lib/subagents/*.test.mjs lib/session-message-router.test.mjs lib/session-model-selection.test.mjs lib/session-runtime-resolver.test.mjs lib/automation*.test.mjs lib/desktop-tray*.test.mjs lib/compact-chat-history.test.mjs lib/desktop-e2e.test.mjs lib/agent-prompt-command-state.test.mjs components/AutomationPanel*.test.mjs components/Room*.test.mjs components/SidebarDisclosure.browser.test.mjs components/subagents/*.test.mjs components/MessageView.test.mjs components/ChatWindow-status.test.mjs
node --test components/RoomSidebarSection.browser.test.mjs
node_modules/.bin/tsc.cmd --noEmit --incremental --tsBuildInfoFile .verification/identity-review/typecheck.tsbuildinfo
```

桌面场景的环境、命令与产物说明见 [桌面自动化测试](../desktop-automated-testing.md#智能体与群聊)。日常开发不执行 Next 生产构建，也不在本地构建发布包。
