# Piora 工作室的数据流与边界

[设计与实现规格](./README.md) · [接口契约](./api.md) · [字段字典](./storage.md) · [执行规则](./execution.md) · [桌面与手机](./connections.md) · [全仓架构](../ARCHITECTURE_GUIDE.md)

工作室把可复用的做法保存为应用。一次运行使用启动时的应用版本，产生任务、证据和可选的记录。聊天仍由原会话管理。用户可以改写记录、继续对话或更新应用，已经完成的任务保留当时的结果。

## 从入口到结果

```mermaid
flowchart TD
  Chat["对话、选区、输入草稿"] --> Host["工作室窗口"]
  Home["侧栏、命令面板、今天"] --> Host
  Host --> Draft["表单与步骤草稿"]
  Draft -->|保存时校验| Apps["应用与版本"]
  Host -->|填写并确认| Run["受理一次运行"]
  Apps -->|冻结版本| Run
  Rule["启用的规则与批次"] --> Run
  Mobile["临时手机连接"] -->|只在获准范围内| Run
  Run --> Queue["任务队列"]
  Queue --> Runner["领取一个步骤"]
  Runner --> Local["本地替换、计算、检索和检查"]
  Runner --> Prompt["模型请求"]
  Runner --> Agent["普通智能体会话与工具审批"]
  Runner --> Person["待答复或核对"]
  Person -->|人工继续| Queue
  Local --> Receipt["结果、尝试与证据"]
  Prompt --> Receipt
  Agent --> Receipt
  Receipt -->|下一步| Queue
  Receipt -->|保存记录步骤| Entries["表格、看板、日程和统计"]
  Receipt -->|完成后按设置转交| Rule
```

## 新增行为时从哪里开始

| 领域 | 主要入口 | 保持的约定 |
| --- | --- | --- |
| 窗口和导航 | [Host](../../components/studio/Host.tsx)、[Studio](../../components/studio/Studio.tsx)、[state](../../components/studio/state.tsx) | 工作室按需加载。临时浏览状态跟随页面。到原会话接管时暂存入口，返回时恢复。普通栏目恢复标记不写入输入或正文 |
| 对话交接 | [entrance](../../components/studio/entrance.tsx)、[Capture](../../components/studio/Capture.tsx)、[Handoff](../../components/studio/Handoff.tsx)、[填空](../../lib/studio/fill/plan.ts) | 选择用户看得到的正文，原聊天草稿和附件不改动。填空只保存固定文字和参数，未标记部分需要自行检查 |
| 编辑、试跑与正式执行 | [validation](../../lib/studio/validation.ts)、[编辑器](../../components/studio/Editor.tsx)、[预演](../../lib/studio/rehearsal/simulate.ts)、[执行](../../lib/studio/perform.ts) | 编辑可以暂时不完整。保存、导入、运行各自校验。试跑中模型和外部操作使用示例，禁止创建任务或写入记录 |
| 数字、条件与导出 | [运算](../../lib/studio/arithmetic.ts)、[十进制](../../lib/studio/decimal.ts)、[条件](../../lib/studio/conditions.ts)、[交稿簿](../../lib/studio/manuscript.ts) | 公式中间值保留分数。展开参数、执行和记录重算共用同一算法。表单规则在服务端同样有效。应用文件遇到整数或非负数限制时使用格式 4，旧定义保持原格式 |
| 应用与数据 | [catalog](../../lib/studio/catalog.ts)、[entries](../../lib/studio/entries.ts)、[agenda](../../lib/studio/agenda.ts)、[insights](../../lib/studio/insights.ts) | 分开核对应用、数据集和单条记录的版本。编辑后重算相关列。历史任务与可编辑数据分别读取 |
| 消息与审批 | [agent](../../lib/studio/agent.ts)、[审批队列](../../hooks/session/dialog-queue.ts)、[待答复快照](../../lib/session-index/dialog-replay.ts) | 复用会话路由、工具权限和停止处理。问题按请求编号排队，用户在原会话答复 |
| 资料与证据 | [sources](../../lib/studio/sources.ts)、[找原文](../../lib/studio/research/passages.ts)、[复核](../../lib/studio/review/compare.ts)、[命令证据](../../lib/studio/verification/observe.ts) | 区分模型说法、引用、工具实际结果和人工确认。重新核对文件不修改原任务，不再次执行命令 |
| 模板、备份和文档 | [sharing](../../lib/studio/sharing/definition.ts)、[transfer](../../lib/studio/transfer/restore.ts)、[publishing](../../lib/studio/publishing/publish.ts) | 模板是可核对的明文定义，备份副本由独立的加密格式承载。导出文档时重新检查任务状态或记录快照 |
| 鸿蒙验收 | [场景记录](../../lib/studio/harmony.ts)、[自动填入](../../lib/studio/scenario-inputs.ts)、[规则](../../lib/studio/rules.ts) | 手动按编号读取。自动核验只接收整条触发编号，冻结到本次输入。记录选择和实际判定使用同一份逐步通过及时间检查 |
| 手机 | [phone/server](../../lib/studio/phone/server.ts)、[授权范围](../../lib/studio/phone/access.ts)、[日程](../../lib/studio/phone/agenda.ts)、[手机页面](../../public/studio-phone/index.html) | 手机服务只处理所选应用或日程，会话审批和资料库仍在桌面 |

## 保存和恢复

[工作室路由](../../app/api/studio/route.ts) 接收视图查询和明确的 JSON 操作，返回禁止缓存的响应。常规请求上限为 2 MiB。上传和加密副本预览、恢复使用独立的大小限制及操作白名单。[服务入口](../../lib/studio/service.ts) 限定常规工作区，校验桌面专属操作、项目路径和身份选择。手机连接与桌面数据服务各自监听，手机网址只连接临时配对服务。

[数据库](../../lib/studio/database.ts) 位于当前 Agent 数据目录下的 `piora/studio/workspace.sqlite`。使用 Node 内置 SQLite 和按版本迁移。写入时先取得写锁。事务函数只允许同步工作，事务外等模型、会话、文件和设备，之后重新核对版本和所有权。完整 Piora 备份通过 [工作室备份模块](../../lib/studio/backup.ts) 处理数据库快照，恢复的副本不会自行接手旧机器上的运行。

- 同一个提交键重试时，[受理逻辑](../../lib/studio/runs.ts) 校验输入和目标指纹。已有提交复用同一项任务。相同文字使用不同的键仍可以是两个独立请求。
- [运行器](../../lib/studio/runner.ts) 在普通工作区启动，任务写入后可立即唤醒。每 15 秒检查过期占用和规则，已有数据库才执行后台检查。每个进程最多同时推进三项任务。每个步骤的所有权有 90 秒有效期并定时续期。
- 本地记录写入和对应步骤的落库在同一次提交里完成。若模型或工具已经发出但结果未知，过期任务进入「待核对」。检查可能的外部影响后再重试。停止不会撤销已生效的修改。
- [自动规则](../../lib/studio/rules.ts) 与 [接力](../../lib/studio/relay.ts) 复用同一套受理与去重机制。应用版本改变或归档会影响相关规则。新建规则时不补跑旧的成功任务。
- [工作室定时规则](../../lib/studio/schedule.ts) 只处理每小时、每天、工作日与每周一。先按保存的时区生成下一格当地时间，再用变更前后的时差反查。跳过不存在的时刻，重复的时刻只取第一次。每次受理和推进规则在同一事务内完成。每日上限按电脑本地日期统计。原有定时任务的 RRULE 解析保持独立。
- 每轮对本机鸿蒙记录只读取一次，所有订阅复用该次结果，各自核对授权与进度。下一轮重新读盘。新场景规则以启用时刻和已见记录的最晚完成时间为起点，完成时间相同的记录合并。缺少完成时间的中断记录可以按更新时间触发核对，不能判为通过。用户选择范围与服务端按应用版本推导的参数一致才接受固定输入。未带自动填入信息的旧授权在重新确认前会暂停。
- 从工作室打开会话时，首次聊天读取会显式请求待答复内容。队列超出大小或条数限制时交给事件流完整回放。快照不进入会话历史缓存。事件流先核对编号再回放，过期答复不能关闭下一条请求。

## 传送内容之前

本地替换、日历、统计、查找和试跑都可以离线使用。模型设计、资料问答和正式的模型步骤只通过用户配置的模型发出。工作室预算按模型步骤及重试统计，一次智能体步骤可能包含多次模型调用。用量取自可用的调用数据，不能据此保证服务商账单。

导出和接收应用时，[定义格式](../../lib/studio/validation.ts) 只传表单与步骤。项目、来源选择、角色到实际身份的映射以及最近记录的读取范围保存在本机绑定里。分享副本默认再剔除说明、填写提示和默认值。判断可疑文本的规则是阅读提示，仍需检查实际文件内容。

手机连接须在桌面单独发起。配对有效期为 5 分钟，核对后建立的连接最长 8 小时。USB 使用本机回环地址与 ADB 反向映射，局域网使用临时 TLS 证书。桌面断开、会话到期或相关授权失效时应拒绝旧令牌。桌面的 [IPC 入口](../../desktop/src/studio-ipc.ts) 对接原生保存、文件选择和连接关闭。

## 回归入口

[验收清单](./verification.md) 按用户可见的行为列出可执行场景。新增步骤类型时，检查解析、编辑、试跑、执行、权限提示、允许的触发来源、模型或设备要求、版本对比、导出和旧版读取边界。需要新增桌面场景时沿用[独立配置和清理流程](../desktop-automated-testing.md)，保留失败证据与隔离范围。
