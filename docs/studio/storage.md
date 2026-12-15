# 存储设计与字段字典

[工作室规格总览](README.md) · [接口契约](api.md) · [任务状态机](execution.md) · [数据流](architecture.md)

排查「我改了字数，为什么回执没变」时，先看 `entries.data.values` 和 `runs.data.app`。记录保留现在的值，任务保留当时使用的应用版本、输入和每次尝试。改表会重新计算当前计算列，原回执可留作对照。任务与记录可以分别删除。

## 存储位置和事务

位置由 `getRuntimeAgentDataDirectory()` 决定，在该目录下使用 `piora/studio/workspace.sqlite`。独立预览、桌面测试和日常配置的根目录可能各不相同。库中包含表格、资料正文、模型输出、项目路径等明文数据。不要把数据库、日志、个人资料或真实配对链接提交到仓库。选择性加密备份只保护导出的文件。

[数据库入口](../../lib/studio/database.ts)通过 Node 的 `node:sqlite` 在每个同步工作单元创建连接。禁用扩展和受信任 schema，开启外键，忙等待 1,800 毫秒。读事务使用 `BEGIN`，非网络路径的读连接请求最多 64 MiB 映射。写事务和迁移使用 `BEGIN IMMEDIATE`。提交前抛错会回滚，最终关闭连接。传入返回 Promise 的回调会失败。不要持锁等待模型、磁盘扫描、用户应答或网络。

[应用版本](../../lib/studio/catalog.ts)与当前定义在同一写事务提交。[任务收尾](../../lib/studio/runs.ts)将记录步骤的插入、任务进度、摘要和完成接力放入同一事务。外部已经执行的工具操作不能靠 SQLite 回滚。模型[用量账本](../../lib/studio/usage.ts)单独写入，漏记不会触发外部动作重试。

## 关系一览

图中连线表示领域关系。具体外键和清理行为以字段表为准。

```mermaid
erDiagram
  apps ||--|{ versions : "保存版本"
  apps ||--o{ entries : "维护记录"
  apps ||--o{ runs : "按版本运行"
  entries ||--o{ entry_days : "索引日期"
  entries ||--o| agenda_due : "投影未完成事项"
  sources ||--o{ passage_owners : "登记片段"
  passage_owners ||--|| passages : "对应行号"
  apps ||--o{ rules : "接收事件"
  rules ||--o{ relay_queue : "等待接收"
  runs ||--o{ relay_queue : "提供结果"
  runs ||--o{ run_links : "上游回执"
  batches ||--|{ batch_members : "保留顺序"
  runs ||--o| batch_members : "独立处理"
  entries o|--o{ batch_members : "提供输入"
```

## 物理字段

`user_version = 13`。以下列出 18 张普通业务表和 1 张 FTS5 虚表，不含 SQLite 自建的影子表、临时查询表或内部索引。`T` 表示 TEXT，`I` 表示 INTEGER，`R` 表示 REAL，`?` 表示本实现允许缺失，`PK` 表示主键。普通 SQLite 表声明的 TEXT 主键由应用传入有效标识。时间戳是 Unix 毫秒，本地民用日期采用 `YYYY-MM-DD`。JSON 列存为 TEXT。列名与 JSON 属性名有区别。

### 应用、表格和日程

| 表 | 列与类型 | 约束、写入与用途 |
| --- | --- | --- |
| `apps` | `id T PK`、`updated I`、`data T` | 当前 `StudioApp`。置顶、归档、日程和目标可直接改当前对象。排序用更新时间，置顶优先。 |
| `versions` | `app T`、`version I`、`data T` | 联合主键 `(app,version)`。每次保存新增 `AppVersion`，保留历史绑定。 |
| `entries` | `id T PK`、`app T`、`updated I`、`data T` | 记录 `Entry`。`entry_list` 按应用和修改时间倒序，`entry_created` 按应用和 JSON 内的创建时间检索。 |
| `entry_sets` | `app T PK`、`revision I` | 每次插入、更新或删除一行，由 `entry_set_INSERT/UPDATE/DELETE` 触发器递增整表修订号。没有修订行时 `entryRevision` 返回 0。 |
| `entry_undo` | `app T PK`、`data T` | 每应用一个最近手动操作。覆盖写入，保存应用新版本时清空。 |
| `entry_days` | `entry T`、`app T`、`field T`、`day T` | `(entry,field)` 联合主键，`WITHOUT ROWID`。外键 `entry → entries.id` 级联删除。`calendar_days(app,field,day,entry)` 用于范围查询。 |
| `agenda_due` | `entry T PK`、`app T`、`day T` | 当前选定日程字段的有效待办。`entry` 和 `app` 分别引用记录、应用并级联删除。索引 `agenda_day`、`agenda_app`。 |

`calendar_INSERT` 和 `calendar_UPDATE` 从 `values` 提取所有形如合法日期的字符串，允许旧字段在恢复版本后重新可用。按日期列查询前还要验证它是当前应用允许的日期字段。按创建时间筛选则以本机时区从起日零点到结束日次日零点做左闭右开查询，跨夏令时也按当地日界线计算。见[筛选范围](../../lib/studio/entry-scope.ts)。

[首页日程](../../lib/studio/agenda.ts)只投影未归档、配置有效且未达到完成值的记录。写记录时同步维护，修改配置或切换归档时重建。可见页的标题与状态取自当前记录，不在投影中保存备注。

### 任务、规则和批次

| 表 | 列与类型 | 约束、写入与用途 |
| --- | --- | --- |
| `runs` | `id T PK`、`app T`、`request T`、`fingerprint T`、`rule T?`、`state T`、`updated I`、`owner T?`、`lease I?`、`data T`、`brief T?` | `request` 唯一，指纹校验重试。`rule` 对应触发规则。`owner` 是执行权令牌，`lease` 是到期毫秒。`data` 保存 `Run`，`brief` 为同事务写入的 `RunSummary`。 |
| `rules` | `id T PK`、`app T`、`active I`、`data T` | `app` 是接收应用，`active` 对应 `enabled` 的 0/1。`data` 存 `Rule`。 |
| `run_links` | `parent T`、`child T PK`、`field T`、`verbatim I` | 父子均为 `runs.id` 外键，任一删除会清掉关系。每个子任务至多一个来源。字段名和原文是否一致保存在关系中。`run_children(parent)`。 |
| `relay_queue` | `seq I PK`、`rule T`、`run T`、`problem T?` | `(rule,run)` 唯一，二者外键级联删除。按 `seq` 取队首，只放引用和阻塞原因。`relay_source`、`relay_order`。规则停用触发 `relay_pause`，清理该队列。 |
| `batches` | `id T PK`、`app T`、`source T?`、`sourceVersion I`、`appVersion I`、`size I`、`created I`、`revision I`、`released I` | `app` 指向目标应用并级联删除，来源应用删除时 `source` 置空。两端版本固定，`size` 为原大小，`0 ≤ released ≤ size` 是已放行的最大序号。索引 `batch_recent`、`batch_app`、`batch_source`。 |
| `batch_members` | `run T PK`、`batch T`、`position I`、`entry T?`、`entryRevision I` | 任务和批次外键级联删除，来源记录删除时置空 `entry`。`(batch,position)` 唯一，序号从 1 开始。`batch_entry(entry)`。 |

`runs` 的索引包括 `run_list`、`run_apps`、`active_runs`、`rule_runs` 和 `run_sharing`。手机按应用、任务内应用版本、状态和时间查找，不能仅凭当前应用 ID 暴露全部历史。批次成员状态切换触发 `batch_changed` 增加批次修订号。移除成员触发 `batch_removed`，递增修订号并删除空批次。详见[批次结构](../../lib/studio/batches/schema.ts)和[放行条件](../../lib/studio/batches/gate.ts)。

### 资料、用量和重试保护

| 表 | 列与类型 | 约束、写入与用途 |
| --- | --- | --- |
| `sources` | `id T PK`、`updated I`、`data T`、`body T` | `data` 为 `Source` 元数据，`body` 单独保存规范化正文，`source_recent(updated DESC,id)`。 |
| `passages` | `source`、`position`、`body`、`tokens` | FTS5，列未声明普通 SQL 类型。前三列为 UNINDEXED，分别记录资料 ID、起始位置和分段正文。对标题及片段生成的 `tokens` 建全文索引。 |
| `passage_owners` | `chunk I PK`、`material T` | `chunk` 对应 FTS 行号，`material → sources.id` 级联删除。`by_material` 供授权范围检索和删除。正文更新或删除前显式清理旧 FTS 行。 |
| `usage_events` | `id T PK`、`at I`、`kind T`、`app T?`、`run T?`、`step I?`、`model T`、`tokens I?`、`cost R?` | 每次响应一条，按 `usage_time`、`usage_app` 汇总。用途 `design / research / extract / prompt / agent`。只存有效正数，未知的用量、定价留空，不据此断言零费用。 |
| `submissions` | `request T PK`、`fingerprint T`、`app T`、`item T` | 新建、导入、批次和恢复的去重凭证。`item` 为对象 ID 或操作回执 JSON。`app_submissions(app)`。 |
| `removed_requests` | `token T PK`、`rule T?`、`started I?` | 退役请求键的 SHA-256。按需保留规则和开始时间参与限额，`removed_daily(rule,started)`。不保存原输入。 |

## JSON 对象

以下按持久化对象拆开解释，后缀 `?` 表示属性可省略。精确的 TypeScript 声明在[共享类型](../../lib/studio/types.ts)、[统计设置](../../lib/studio/insight-options.ts)、[必做检查](../../lib/studio/verification/checks.ts)和[批次契约](../../lib/studio/batches/contracts.ts)。

### 应用、输入和步骤

| 对象 | 字段 | 含义 |
| --- | --- | --- |
| `AppVersion` | `id, revision, updated, spec, binding` | 同一应用多个版本共用 ID。保存递增版本号，`spec` 为可携带的定义，`binding` 描述所选本机资源。 |
| `StudioApp` | `AppVersion` 加 `pinned, archived, shareEpoch?, restoredAt?` | 置顶和归档标志。归档会使原手机授权失效。选择性恢复时记录恢复时间。 |
| `StudioApp` 的偏好 | `agenda?, agendaRevision?, insight?, insightRevision?` | 独立计数。定义变更后只保留仍兼容的偏好，失效时递增相应修订号。 |
| `Blueprint` | `title, description, icon, fields[], steps[]` | 应用名、说明、图标、最多 24 个字段、1 至 24 个步骤。字段顺序影响导入映射及展示。 |
| `Field` | `name, kind, required?, hint?, initial?, choices?, total?, whole?, nonnegative?` | 类型 `text / multiline / number / date / choice`。选项取自 `choices`，数值可关闭合计、要求整数或非负。表单值按字段名称存字符串。 |
| `Step` | `kind, title, text, when?, role?, checks?, contains?, column?` | 文本模板或相对路径。可设执行条件、模型角色、智能体必做检查、文件包含内容、计算列。各类步骤见[执行规则](execution.md)。 |
| `Condition` | `slot, op, value?` | 引用输入、已有结果或支持的内置槽位。`empty / present` 无需比较值。 |
| `Binding` | `project?, sourceSession?, sources[], language, budget, recent?, roles[]?` | 项目、来源会话、资料 ID、语言和模型步骤预算。语言默认 `zh-CN`，预算默认 5，范围 1 至 50。资料最多 32 项。 |
| 默认模型与角色 | `identity?, model?, strategy` 和角色 `name` | 默认选择在 `binding` 顶层，角色覆盖放入 `roles`。策略 `default / economy / context`。没有密钥字段。 |
| `RecentScope` | `fields[], limit, note` | 允许读取的记录列、条数 1 至 20 和是否含备注。未授权时 `{{@rows}}` 给出空列表。 |
| `Agenda` | `date, title?, status?, done?` | 日期列、标题列、状态列和代表完成的选项。 |
| `InsightSettings` | `period, start?, end?, axis, measure, dimension, goal?, onHome?` | 周期、可选区间、日期轴、度量、分组、目标和首页开关。三个选择分别留空时用创建时间、记录数、不分组。 |

`piora.app` 文件只携带 `format, version, spec`。[导出版本选择](../../lib/studio/validation.ts)按特性优先级计算。数值限制用 4，引用最近记录用 3，必做检查用 2，基础定义用 1。文件格式号、应用修订号、数据库迁移号各自独立。模板文字可能包含私人信息，导出前仍需查看预览。

### 记录、资料和撤销

| 对象 | 字段 | 含义 |
| --- | --- | --- |
| `Entry` | `id, appId, revision, created, updated, values, note, runId?, fromTable?` | `values` 是字符串字典，包含输入和已落表的计算列。编辑时保留历史列和原创建时间。`runId` 可指向生成该行的记录步骤。 |
| `TableOrigin` | `runId, table, row, edited?` | 从已完成任务报告选取的表格坐标。服务器核对原回执后添加，行内容被修改时标记。它不能用来证明工具执行成功。 |
| `StoredChange` | `key, type, count, at, appRevision, before?, after[]` | 最近一次手工创建、修改、删除、导入、移动或手机操作。`before` 存原行，`after` 只存写入的 `id, revision`。列表仅返回前四项。 |
| `Source` | `id, kind, title, revision, updated, size, digest, fileDigest?, project?, path?, sessionId?` | 来源为 `note / file / chat / upload`。`size` 按规范化正文字符串长度，`digest` 标识正文，原文件摘要另存。项目路径和会话引用只在对应来源存在。 |

[撤销算法](../../lib/studio/changes.ts)检查当前应用版本、撤销键和每个目标行的修订号。对比失败会整体回滚。恢复旧行会给它更高的修订号，避免旧页面误写。整批撤销只影响本次导入的行，之后自动追加的行保留。`entry.forget` 丢弃撤销凭证，不回滚数据。

[资料更新](../../lib/studio/library.ts)校验类型、原有绑定和版本，规范化换行，正文最多 500,000 个 UTF-16 代码单元。标题、正文和原文件摘要都未变时返回原对象。有变化则在同一事务替换索引。删除资料时，凡是绑定了这份资料的应用，其启用中的规则都会停用。历史任务可能仍有曾经引用的摘录。

### 任务和事件

| 对象 | 字段 | 含义 |
| --- | --- | --- |
| `Run` | `id, app, inputs, origin, ruleId?, event?, started, updated` | 任务、冻结的 `AppVersion`、解析后的输入、来源 `manual / trigger / mobile`、规则和事件说明、受理和更新时间。 |
| `Run` 的进度 | `state, cursor, revision, attempts[], pauseRequested?, extraBudget?, reason?` | `cursor` 是从 0 起的步骤下标，`attempts` 保存尝试历史。重试追加一项，额外预算只对本任务生效。 |
| `Run` 的来源信息 | `batch?, relay?, mobileInput?` | 批次 `{id,position,total}`、接力信息和是否包含手机输入。普通桌面任务也可能由手机答复。 |
| `Relay` | `field, sourceRevision, mode, mobileInput?, reviewedAt?, edited?` | 接收字段、上游应用版本、`review / local` 模式、输入标志、核对时间和编辑标志。 |
| `Attempt` | `index, state, started, ended?, output, error?, proofs[], citations?, sessionId?, commandId?, usage?, verification?` | 每次尝试的步骤下标、状态、时间、输出、错误、证据、引用、会话和命令关联、用量、检查结果。 |
| `Proof` | `kind, label, detail?, sourceId?, citation?, digest?, at?` | 区分 `local / model / command / source / device / human`。引用定位为 `{number,start,length}`，摘要用于识别当时所见的版本。 |
| `Citations` | `spans[], unmatched[]?, unnumbered?, overflow?` | 每项 `{at,number}` 中偏移按本次纯文本输出的 UTF-16 代码单元计算。另列无法对齐的编号、缺编号和超限标志。 |
| `Verification` | `results[], incomplete?` | 检查项 `{command,tool,code?,ok}`。缺失、失败、并行、顺序错误、随后还有操作、未配对、未结束分别有独立原因。 |
| `Usage` | `model, tokens, partialTokens?, cost?, partialCost?` | 区分完整费用与已知小计。一个智能体尝试可包含多次模型响应。 |
| `RunSummary` | `id, appId, title, icon, step, total, preview, state, cursor, revision, origin, started, updated, tokens` | 列表投影。预览折叠空白并截至 160 个代码单元，首页会进一步清空预览。 |
| 摘要附加项 | `reason?, ruleId?, batch?, batchBlocked?, skipped[]?, relay?, agentSession?, cost?` | 门控阻塞在读取时计算。`agentSession` 供桌面接管，手机使用自己的投影。 |
| `Rule` | `id, appId, appRevision, revision, name, enabled, inputs, trigger, created, dayLimit` | 接收端、绑定的应用版本、规则本身的修订号、默认输入、触发类型、创建时间和限额。 |
| `Rule` 的观测 | `next?, last?, observed?, scenario?, issue?` | 下次计划、上次触发、最近基线、鸿蒙 `{fields,through}` 水位及异常原因。`pending` 和 `inFlight` 由查询补充。 |

触发类型及参数见[接口中的规则](api.md#自动规则)。任务详情可临时装饰 `parent, children, moreChildren, batchBlocked`，不会递归复制上下游的正文。参见[回执关系](../../lib/studio/handoffs.ts)和[摘要生成](../../lib/studio/summary.ts)。

## 一次修改应当带哪个版本

| 要做的事 | 传入值 | 发生冲突时 |
| --- | --- | --- |
| 修改定义、归档、启动 | 当前应用 `revision` | 取回最新定义，比较后重新确认。恢复旧定义是一次新保存。 |
| 编辑或删行 | `appRevision` 加记录 `revision` | 先核对字段有没有变，再核对行。 |
| 修改首页日程或统计 | `appRevision` 加对应偏好的 `revision`，初始 0 | 重读本项设置。另一项偏好变化无需覆盖。 |
| 批量导入记录 | `appRevision, snapshot, token` 和原预览输入 | `snapshot` 是整表修订号。重做预览后再决定是否包含重复行。 |
| 操作任务、规则、资料或批次 | 对象自己的 `revision` | 刷新该对象。任务进度变化也可能使旧按钮失效。 |
| 删除归档应用 | 完整标题与当前影响预览 `token` | 重读影响范围。先解决所有未结束任务。 |

### 丢失响应与删除

- `runs.request` 以来源和键区分，`fingerprint` 覆盖应用、版本、原输入及适用的交接或批次元数据。同键同请求返回原任务，参数不同返回 409。客户端应保留原 JSON 和属性顺序。
- `apps:`、`entries:`、`imports:`、`batch:`、`copies:` 分别用于新建应用、新建行、导入、批次和恢复。导入重放只返数量，无法再读出旧样本。新建表复用应用请求键。未提供可选去重键的操作没有这一保证。
- [删除任务](../../lib/studio/retention.ts)只允许已完成或已取消的任务。删除会留请求摘要，解除用量的任务关联，级联清理关系。原先落表的行保留。用量按响应记录，缺失或删掉的导航关联不能用来重新打开任务。
- 删除应用必须先归档，核对名称、影响预览和未结束数量。停用其他应用对它的记录及完成监听，退役相关请求，解除用量关联，清除应用、版本、记录、撤销、规则、任务和整表计数。共享资料、独立聊天、外部文件及以前导出的备份由各自入口管理。

## 迁移与恢复

首次连接读取 `PRAGMA user_version`。版本不同时加写锁再读，逐段补齐。比当前代码新的库返回 409，避免旧程序按旧定义写入。不要手改版本号。

| 迁移目标 | 变更与回填 |
| --- | --- |
| 1 | 创建应用、版本、记录、任务、规则、资料与 FTS5。 |
| 2 | 逐条回填任务摘要，建立按应用查询的索引、整表修订号和三种记录触发器。 |
| 3、4 | 加入手机按版本查找索引，再加入撤销和提交去重表。 |
| 5、6 | 从旧尝试的用量回填账本，使用尝试自身的时间。增加退役请求和规则计数索引。 |
| 7、8 | 加入交接关系与待办投影。 |
| 9 | 建日期索引表，以真实有效日期回填并维护插入和更新触发器。 |
| 10、11 | 加入接力队列、停用清理、按记录创建时间检索的表达式索引。 |
| 12 | 建批次、成员、进度触发器。 |
| 13 | 由现有 FTS 行号和来源回填 `passage_owners`，保留原文和偏移，增加资料近期索引。 |

两种恢复有不同的数据范围。

1. [选择性加密副本](../../lib/studio/transfer/restore.ts)分配新应用、记录和版本序列，恢复到「已归档」。可选正文按笔记导入，保留所选应用的历史版本、记录、目标和日程。身份、模型、项目、原始会话、最近记录授权、自动规则和任务运行史不随副本继承。
2. [完整配置备份](../../lib/studio/backup.ts)使用 SQLite 快照。恢复时在专用暂存副本执行完整性检查、验证定义和偏好、映射项目、重建日程，停用活动规则并把未结束任务改为 `cancelled / restored`。本机崩溃后的租约恢复走[另一条路径](execution.md)。

验证入口包括[存储和事务](../../lib/studio/core.test.mjs)、[保留与删除](../../lib/studio/retention.test.mjs)、[配置备份](../../lib/studio/backup.test.mjs)、[加密副本](../../lib/studio/transfer.test.mjs)及[日程](../../lib/studio/agenda.test.mjs)。
