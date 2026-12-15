# 工作室接口契约

[规格总览](README.md) · [字段字典](storage.md) · [状态转换](execution.md) · [桌面与手机协议](connections.md)

本文描述 Piora 当前分支内的客户端和服务端如何通信。入口为 [`/api/studio`](../../app/api/studio/route.ts)，运行于 Next.js 的 Node.js 进程，实际分派见 [`service.ts`](../../lib/studio/service.ts)。调用方沿用应用现有的登录、同源和桌面会话机制。第三方接入前应单独设计授权与兼容策略。手机只能访问临时服务。

## 约定与错误

- `GET` 用查询参数 `view` 选择视图。省略表示总览，空字符串不等于省略。`POST` 要求 JSON 对象和 `Content-Type: application/json`，操作名为 `action`，参数在同一层。表中 `?` 表示可选，`[]` 表示数组。枚举用斜线分隔。除下载外直接返回对象或数组，无统一 `data` 包装。响应标记 `private, no-store`。
- 只允许 `normal` 工作区。文中标注「桌面」的入口还会验证桌面会话。存在等待重启的完整配置恢复时，保留 GET 和 `find.preview / view.filter / office.export / phone.status / phone.stop`，其余 POST 返回 409。不要把配置恢复与导入若干应用副本混淆。
- ID 长度 1 至 128，首字符为 ASCII 字母或数字，后续允许字母、数字、点、下划线、冒号和短横线。版本通常为正安全整数。`offset` 从 0 开始。字段值是字符串，包括日期和数字。时间戳是毫秒。字符串长度按 JavaScript UTF-16 代码单元，传输大小按字节。
- 读取后修改时带回对应版本。创建或导入遇到响应丢失，应复用相同键和原始参数。换键会被视作另一次提交。任务受理成功仅说明获得任务 ID，后续通过 `view=run` 读取状态。参见[请求键与修订号](storage.md#一次修改应当带哪个版本)。

| 请求 | JSON 上限 | 允许操作 |
| --- | --- | --- |
| 普通 POST | 2 MiB | 按动作自身的校验处理 |
| `?upload=1` | 12 MiB | 仅 `source.upload`、`table.sheet`，另有解码后文件限制 |
| `?transfer=1` | 24 MiB + 65,536 字节 | 仅桌面的 `copy.preview`、`copy.restore`，先检查桌面身份 |

两种标志按是否存在判断。不要同时传递，两套动作白名单没有交集。应用动作本身还会限制字段、行数和内容。

| HTTP | 常见情况 | 调用方应对 |
| --- | --- | --- |
| 200 | 操作受理，或返回了带 `invalid`、`error` 等信息的预览 | 继续检查结果对象。工作表读取成功也可能只有当前表的解析错误。 |
| 400、415、422 | JSON、字段、动作参数错误，媒体类型不支持，或模型返回的提取格式无效 | 定位输入或修改建议，不自动重复付费请求。 |
| 403 | 运行配置不支持、缺少桌面身份、越出授权目录 | 回到原授权入口，勿扩大访问范围重试。 |
| 404 | 未知视图、未识别的主分派动作或目标已不存在 | 清除旧选择并刷新列表。子分派的未知操作也可能返回 400。 |
| 409 | 版本、指纹、预览、许可或任务状态变化 | 保留用户草稿，重读后对照。要求重新确认时不得自动替用户确认。 |
| 413 | 请求体过大或领域数据超限 | 减少体积或分批处理。 |

路由错误返回 `{"error":"…"}`，消息最多 500 个代码单元，可能是本地化键或文本。其他已知领域异常可携带自身状态码。工具或模型执行失败常体现在任务的 `attempts` 中，不能只看最初的 HTTP 状态。

## 一个可以复核的最小例子

以下例子在独立测试配置中依次调用。每次全新试验使用新键。`APP_ID` 和 `RUN_ID` 代表前一步实际返回的 `id`，初始版本为 1。示例只用本地步骤。

**第一步，保存一张只有篇名的登记表。** `POST /api/studio`

```json
{
  "action": "app.save",
  "requestKey": "example-app-01",
  "spec": {
    "title": "收稿登记",
    "description": "登记一篇稿件并留下回执",
    "icon": "book",
    "fields": [{"name": "篇名", "kind": "text", "required": true}],
    "steps": [
      {"kind": "record", "title": "登记", "text": "收到《{{篇名}}》"},
      {"kind": "report", "title": "回执", "text": "已登记《{{篇名}}》"}
    ]
  },
  "binding": {"language": "zh-CN"}
}
```

**第二步，发起一次运行。** `POST /api/studio`

```json
{
  "action": "run.start",
  "appId": "APP_ID",
  "revision": 1,
  "key": "example-run-01",
  "inputs": {"篇名": "雨后"}
}
```

**第三步，交叉检查任务与表格。** 读取 `GET /api/studio?view=run&id=RUN_ID`，待 `state=completed` 后，最后一次成功尝试的 `output` 应为「已登记《雨后》」。再读 `GET /api/studio?view=entries&id=APP_ID`，应有一行，`values.篇名` 为「雨后」，`note` 为「收到《雨后》」，`runId` 等于上一步任务。重放第二步应返回同一 ID，改篇名但沿用同一键应收到 409。

**第四步，验证并发编辑。** 将下例的 `ENTRY_ID` 换为第三步的记录 ID。`POST /api/studio` 成功后记录的 `revision` 应递增，再发送一次旧版本编辑应返回 409。回执仍保留原来的篇名。

```json
{
  "action": "entry.save",
  "id": "ENTRY_ID",
  "appId": "APP_ID",
  "appRevision": 1,
  "revision": 1,
  "values": {"篇名": "雨后初晴"},
  "note": "已改题"
}
```

## GET 视图

共用对象见[类型声明](../../lib/studio/types.ts)。`id` 的语义取决于视图。下表的视图名就是 `?view=` 后面的值。

| 视图 | 其余参数 | 成功结果与边界 |
| --- | --- | --- |
| 省略 `view` | 无 | `StudioState` 包含应用、未归档身份摘要、规则及队列、资料元数据、近期任务、活跃任务、今日计数和用量、桌面标志及适用的配对状态。近期最多 20 条，`open` 按运行 16、可调度排队 4、待处理 8 分别取数，预览正文清空。另有待放行批次计数与最多 4 个摘要。 |
| `launcher` | 无 | `{id,title}[]`，仅置顶且未归档的应用。数据库尚不存在时直接返回空数组。 |
| `badge` | 无 | `{waiting,phone?}`，待处理任务数加待放行批次数。无库时返回 `{waiting:0}`。 |
| `activity` | `apps` 为逗号分隔的 1 至 6 个应用 ID | 按 ID 返回 `{count,updated,snapshot}`，空表最新更新时间可为空。 |
| `recent` | `id, revision` 为应用及定义版本 | 按已保存授权返回 `{count,text}`。`text` 为序列化的记录投影。无授权或已归档返回 409。 |
| `versions` | 应用 `id, before?` | `AppVersion[]`，版本倒序，每次最多 20 条，`before` 为不含本身的上界。 |
| `removal` | 已归档应用 `id` | `{versions,entries,tasks,unfinished,rules,watchers,token}`。删除前再次验证。 |
| `entries` | 应用 `id, offset?, snapshot?` 及下方筛选项 | `EntryPage`，每页 100 行。`count` 针对筛选全集。首次普通查询有合计、分组、适用的日历与撤销摘要。携带快照时核对一致性，省去部分聚合。 |
| `entry` | 记录 `id`，应用 `app`，`run?` | `{row,version,missingRun?}`。`run` 用于校验来源。关联回执已删除时不返回失效链接。 |
| `agenda` | `period?=late / today / week, offset?` | `{today,active,counts,offset,limit,rows}`，每页 6 条。`week` 指明天起的 7 天。未指定时优先今天，其次逾期、未来，均为空则回到今天。 |
| `agenda.entry` | 记录 `id`、应用 `app`、日程修订 `revision`、应用版本 `version` | 当前仍在日程上的 `Entry`。已完成、已移除或配置变化需刷新。 |
| `goal` | 应用 `id` 和统计偏好修订 `revision` | 首页已启用的目标进度 `{rows,included,amount}`，不带分组与正文。 |
| `runs` | `id?, rule?, parent?, origin?, filter?, q?, offset?` | `RunSummary[]`，每次最多 60 条。`id` 指应用，`parent` 指上游任务，`origin` 为 `manual / mobile / trigger`。 |
| `run` | 任务 `id` | `RunDetail`，包含尝试、证据和可选的上游、前 5 个下游及 `moreChildren`。 |
| `batches` | `offset?, held?=1` | [`BatchHeader[]`](../../lib/studio/batches/contracts.ts)，最多 24 条，`held=1` 只列待放行批次。 |
| `batch` | 批次 `id` | `BatchPage`，含冻结版本、各任务摘要、来源是否变化、实际输入、牵涉规则和可用的样例。 |
| `recap` | `span=day / week, date`，可选 `archived=1, id, bucket, page` | [`Recap`](../../lib/studio/recap/contracts.ts) 含每天及各应用计数。`id` 指定应用后才可分页或选 `completed / review / active / cancelled / entries`。详情每页 24 项，页号从 0 起。记录按创建时间，任务按更新时间。 |
| `usage` | `days?=1 / 7 / 30`，应用 `id?` | 默认 7 天。`{totals,daily,models,sources,latest}` 区分未上报和缺定价。 |
| `source` | 资料 `id` | `Source` 加 `body`。总览只含元数据。 |
| `scenarios` | 桌面，无参数 | 最多 60 条[鸿蒙执行摘要](../../lib/studio/harmony.ts)，按时间倒序。只读取日志。 |
| `copies` | 桌面，无参数 | [`CopyItem[]`](../../lib/studio/transfer/contracts.ts)，含版本、行数、状态、资料引用、缺失计数和快照标记 `tag`。 |

### 查找与筛选

| POST 动作 | 输入 | 返回 |
| --- | --- | --- |
| `find.preview` | `text` 最长 120，`area=all / app / entry / run / source`，`archived` 布尔，`app?`，单类可传 `before?={updated,id}` | [`{groups,changed}`](../../lib/studio/find/contracts.ts)。结果包含命中位置、前后片段、对象修订。数据变化时重新核对。 |
| `view.filter` | `params` 为不带问号的 URL 查询字符串，最长 16,384 | 分派 `view=entries / runs / insight`，前两者与 GET 同构。统计只走本动作，直接 `GET ?view=insight` 返回 404。 |

- 记录筛选支持 `q` 最长 250，`order=updated / old / new / calendar`，`from` 含起点、`until` 不含终点，按创建时间毫秒过滤。`group` 选分类列，`choice` 选分类值。日历需要 `dateField, month=YYYY-MM`，可加当月的 `day`。从统计下钻用 `windowAxis, windowStart, windowEnd`，可再成对传 `windowBy, windowValue`。
- 任务 `filter=all / open / active / attention / review / completed / cancelled`，默认 `all`。`review` 优先等待、已中断、暂停、失败，同类较旧的排前。`q` 最长 250，只匹配可见标题、输入、输出和错误。
- 统计参数为 `view=insight&id=APP_ID&revision=1&period=month`，这里 `revision` 是应用版本。可指定 `axis, measure, dimension`，留空分别按创建时间、条数、不分组处理。`period=month / 7 / 30 / year / all / custom`，自定义时提供 `start,end`。返回 [`InsightResult`](../../lib/studio/insight-options.ts)，含快照、合计、分组、时间序列和未注明日期的数量。

## POST 应用和记录

### 应用与偏好

| 动作 | 输入 | 结果和副作用 |
| --- | --- | --- |
| `app.design` | `request` 最长 14,000，`binding?, prior?` | 模型生成 `{spec,usage}`。`prior` 为待修改的定义。只返回建议。 |
| `app.save` | `spec, binding?, requestKey?`，修改时加 `id, revision` | 返回 `StudioApp`。验证项目、身份和资料。保存新版本会暂停相关规则、收紧批次放行、撤销受影响的手机共享。 |
| `app.flag` | `id, revision, flag=pinned / archived, value` 布尔 | 返回当前 `StudioApp`。归档影响规则、日程和共享。恢复使用不会自动恢复那些授权。 |
| `app.remove` | `id, title, token` | 仅已归档且没有未结束任务时可删除。必须匹配当前名称及 `removal` 预览，返回 `{ok:true}`。 |
| `agenda.set` | `appId, appRevision, revision, agenda` | `revision` 为日程修订号，初始 0。`agenda={date,title?,status?,done?}`，传 `null` 关闭。返回更新的 `StudioApp`。 |
| `insight.set` | `appId, appRevision, revision, insight` | `revision` 为统计修订号，初始 0。统计参数可加 `goal` 正数字符串及 `onHome`，传 `null` 清除设置。返回更新的 `StudioApp`。 |

定义遵循[字段字典](storage.md#应用输入和步骤)和[验证实现](../../lib/studio/validation.ts)。名称单行最长 80，说明最长 500，定义序列化后不超过 60,000。字段名唯一、最长 40，不能以 `@` 开头、含花括号或换行、占用对象原型名称。选择项最多 40 个，每个最长 120。多行输入最长 12,000，其他输入最长 500。缺省字段采用初始值或空串，显式空串仍按空值校验。拒绝未知字段，完整输入序列化后小于 48,000。步骤标题最长 100，模板最长 10,000。

### 行编辑和导入

下表用 `A` 表示同层参数 `appId, appRevision`，用 `R` 表示同层参数 `id, revision`，其中 `id` 指记录。请求中不需要名为 A 或 R 的键。

| 动作 | 输入 | 结果和副作用 |
| --- | --- | --- |
| `entry.save` | A，`values, note?, requestKey?`，编辑再带 R | 返回 `Entry`。按当前定义重算计算列，保留旧列。 |
| `entry.move` | A、R、`field, value` | 只修改一个选择列。必选列不能移到空值。返回 `Entry`。 |
| `entry.reschedule` | A、R、`field, value` | 只修改日期列，值必须是有效民用日期，返回 `Entry`。 |
| `entry.delete` | A、R | 删除并设置最近撤销项，返回 `{ok:true}`。 |
| `entry.undo` | A，`key` 取自 `EntryPage.undo.key` | 在版本匹配时撤销最近手动变更，返回 `{ok:true}`。 |
| `entry.forget` | A，`key` | 清除该撤销项，返回 `{ok:true}`。 |
| `entry.extract` | A，`text` 最长 16,000，`model` | 由指定模型产生最多 40 条建议，返回 `{items,discarded,usage}`。生成前后检查定义，不写入表格。 |
| `entry.preview` | A，`rows, includeDuplicates?, mapping?, trace?` | [导入预览](../../lib/studio/import-entries.ts) `{snapshot,token,count,duplicates,invalid,errors,sample}`，样本最多 4 条。 |
| `entry.import` | 原预览参数及 `snapshot, token, requestKey` | 原子写入。带键的重放可返回 `recovered:true` 及数量。成功后重读新快照。 |
| `table.sheet` | `content` 是 XLSX 的 Base64，`sheet?` 从 0 起，最大 127 | 解码后不超过 2 MiB。返回工作表列表、选中项、预览表或错误、公式缓存及隐藏统计。 |
| `table.preview` | `title, language, fields, rows, includeDuplicates?, mapping?, trace?` | 新建表预览。仅采用 1 至 24 个列的 `name, kind, choices?`，本地生成单个记录步骤，返回导入预览及 `token`。 |
| `table.create` | 原建表预览参数及 `token, requestKey` | 一次事务创建应用与记录，返回 `StudioApp`。 |

导入的 `rows` 是 1 至 2,000 项 `{values,note?,created?}`。默认按表单值和备注跳过重复行。无新数据或有无效行时拒绝整批提交。工作室客户端应总是带回预览凭证及请求键。兼容的 `entry.import` 调用在没有请求键、来源追踪和凭证时仅核对快照，缺少去重重放保证。

从回执取表时附 `trace={runId,revision,table,selected}`，表号与所选数据行从 1 开始。`mapping` 按目标列再加备注列排列，列下标从 0 开始，`-1` 表示不映射。服务端[重读原任务](../../lib/studio/table-origin.ts)后核对坐标和值。改动列映射、行或重复策略后重新预览。

## POST 任务、批次和自动执行

### 一次任务

| 动作 | 输入 | 结果和限制 |
| --- | --- | --- |
| `run.start` | `appId, revision, key, inputs`，可选 `handoff={runId,revision,field}` 及 `allowTools` | 应用版本和唯一键受理为 `Run`。交接时指定上游回执版本及目标字段。含智能体的应用须显式 `allowTools:true`，鸿蒙步骤须使用桌面。 |
| `run.control` | 任务 `id, revision, operation`，按需提供 `answer, allowTools` | 返回更新的 `Run`。`pause / resume / cancel / answer / retry / extend / approve` 的合法来源状态见[控制表](execution.md#任务控制)。操作含鸿蒙步骤的任务仍需桌面身份。 |
| `run.compare` | 任务 `id, revision` | [比对结果](../../lib/studio/review/compare.ts) `{at,items}`。根据旧证据核对当前授权的资料与文件，最多 144 项、其中文件最多 24 项。无法读取或解绑分别报告，不改原回执。 |
| `run.remove` | 任务 `id, revision` | 已完成或取消才允许移除，返回 `{ok:true}`。 |

`answer` 用于等待人工回复，最长 4,000。`approve` 用于接力复核，正文也放在 `answer`，最长 12,000。接收应用有智能体时还要传 `allowTools:true`。普通工具审批仍由会话自己的审批通道处理。

### 批次

[请求与返回类型](../../lib/studio/batches/contracts.ts) · [预览](../../lib/studio/batches/preview.ts) · [提交与控制](../../lib/studio/batches/actions.ts)

| 动作 | 输入 | 返回及副作用 |
| --- | --- | --- |
| `batch.preview` | `source, sourceRevision, target, targetRevision, rows` | `{token,rows,automations,modelSteps,maximumSteps,agents}`。两端为应用 ID 和应用版本。检查源行、目标完整表单、授权及相关规则。 |
| `batch.start` | 原预览参数加 `token, key`。含智能体时 `allowTools:true` | 同一事务建立全部成员，返回 `BatchPage`。默认只放行首项。重复键和相同请求返回原批次。 |
| `batch.control` | 批次 `id, operation`。`next / all` 还需 `revision, head`，含智能体时 `allowTools:true` | `head` 为当前 `next.id`。`next` 继续一项，`all` 继续余项，`hold` 阻止后续启动，`cancel` 取消未结束任务。后两者无需依赖变化中的修订号。返回 `BatchPage`。 |

批次限定 1 至 20 行，每项 `{id,revision,values}` 分别为源记录 ID、源记录版本和所有已确认的目标字段值。行不能重复，序列化后不超过 480,000。`maximumSteps` 为每项模型步骤预算乘行数，不能换算为固定调用次数或费用。含鸿蒙步骤的预览、放行和控制需要桌面环境。

### 自动规则

[规则校验](../../lib/studio/rules.ts) · [完成接力](../../lib/studio/relay.ts) · [执行时序](execution.md#自动规则与接力)

| 动作 | 输入 | 结果 |
| --- | --- | --- |
| `rule.enable` | `appId, appRevision, name, inputs, trigger, authorize:true, dayLimit?`，重新启用时加规则 `id, revision` | 返回 `Rule`。名称最长 100。默认限额 10，范围 1 至 48。活动规则最多 50 条。重授会清除该规则旧的接力队列。 |
| `rule.skip` | 规则 `id, revision`、队首 `runId` | 跳过确认的队首结果并唤醒调度，返回 `{ok:true}`。 |
| `rule.disable` | 规则 `id, revision` | 停用并清理待接收队列，返回 `{ok:true}`。 |
| `rule.remove` | 规则 `id, revision` | 删除规则，已生成的任务保留，返回 `{ok:true}`。 |

| `trigger.kind` | 其他属性 | 启用条件 |
| --- | --- | --- |
| `time` | `frequency=hourly / daily / weekdays / weekly, time, timezone` | 24 小时制 `HH:mm`，有效时区名，例如 `Asia/Shanghai`。 |
| `file` | `path` | 已授权项目下的相对路径，最长 1,024。 |
| `git` | 无 | 绑定可读取当前提交的项目。 |
| `source` | `sourceId` | 指定已关联资料。 |
| `entries` | `appId` | 监听来源应用的整表修订。 |
| `completed` | `appId, sourceRevision, field, mode=review / local` | 有明确末步结果的上游，接收字段必须为多行文本。自动本地模式仅可接收至规定的本地步骤。 |
| `harmony` | 无 | 桌面环境和可识别的场景输入。监听后续完成的场景。 |

`inputs` 只包含固定字段，动态接力字段或自动填入的场景字段由服务端提供。启用规则不会代替原会话的权限决策。

## POST 资料和研究

[资料分派](../../lib/studio/sources.ts) · [文件夹结构](../../lib/studio/folders/contracts.ts) · [摘录校验](../../lib/studio/research/question.ts)

| 动作 | 输入 | 返回及影响 |
| --- | --- | --- |
| `source.note` | `title, body, kind?=note / chat, sessionId?`，更新另带 `id, revision` | `Source` 元数据。标题最长 160，正文最多 500,000。不能借更新更换来源类型和会话绑定。 |
| `source.upload` | 带扩展名的 `title`、Base64 `content` | 解码后最多 8 MiB，提取可读正文后返回 `Source`。不保留可刷新项目路径。 |
| `source.file` | `project, path` | 检查授权项目和相对路径，读取最多 8 MiB 的文件，保存内容与文件摘要，返回 `Source`。 |
| `source.refresh` | `id, revision` | 仅原项目文件可刷新。沿用旧绑定重新读取并返回 `Source`。 |
| `source.delete` | `id, revision` | 删除正文和检索片段，停用依赖该资料的活动规则，返回 `{ok:true}`。 |
| `source.folder.scan` | `project, folder?, nested?` | `{folders,documents,excluded,limited}`。`folder` 为空时从项目根目录枚举。 |
| `source.folder.review` | 原扫描范围，`files:[{path,stamp}]` | `ReviewItem[]`，逐项报告新增、更新、相同、冲突、变化、过大或不可读。可导入项包含 `token`、片段与影响范围。 |
| `source.folder.link` | 原范围，`files:[{path,stamp,token}]`，涉及规则或待处理任务时 `acknowledge:true` | 重新读取并原子关联。返回 `{path,title,id,revision,status}[]`。 |
| `source.search` | `query, sources?, exact?` | 本地检索返回 `Passage[]`。`exact:true` 做原文字面匹配。要限定范围应显式提供非空资料 ID 列表。 |
| `source.ask` | `query, sources, binding?` | 先向模型发送问题扩展检索词，复核授权后最多选 7 段。命中后再发问题与片段，返回 `{hits,answer,usage}`。无命中时仍可能有扩词用量。 |
| `source.excerpts` | `query, sources, excerpts, acknowledge:true, binding?` | 按给定顺序重读选段，检查引用范围和资料版本，返回 `{hits,answer,usage}`。 |

目录扫描最多深入 6 层，枚举上限 2,500，候选上限 400。一次选择最多 32 个文件，合计最多 32 MiB、1,200,000 个正文代码单元。遇到 `limited` 要缩小目录再查。候选过滤和目录授权见[文件选择](../../lib/studio/folders/selection.ts)。

问题最长 600。检索或提问最多指定 32 份资料。指定摘录时最多 7 段，每段 `{sourceId,digest,title,offset,length}`，长度 1 至 850，偏移从 0 开始。同一原文不允许重叠。资料 ID 集合必须恰好覆盖摘录来源。回答请求只带问题、编号、标题和正文，不附项目路径。

## POST 导出、恢复和临时共享

### Office 文件

`office.export` 共用 `format, id, revision, language`，语言为 `zh-CN / en`。成功响应为二进制附件，返回对应 MIME 类型及 `Content-Length`。失败时先读 JSON 错误，避免把错误信息保存为文件。

| `format` 与对象 | `id, revision` 对应 | 其他参数与限制 |
| --- | --- | --- |
| `docx` 任务报告 | 已完成任务及其修订号 | `includeSources?`，需要有可用的成功输出。 |
| `xlsx` 记录 | 应用及其版本 | `params?` 为筛选查询串，`snapshot, count` 须匹配。筛选结果 1 至 20,000 行，受 12 MiB 数据大小检查约束。 |
| `xlsx` 批次 | 批次及其修订号 | `batch:true, includeInputs` 布尔。是否在文件中包含输入须明确选择。 |

[发布实现](../../lib/studio/publishing/publish.ts)先固定读取结果，再生成文件。纯文本、Markdown、CSV、JSON 和应用定义的普通下载使用各自页面的客户端导出逻辑。

### 选择性加密副本

以下三个操作限桌面。`copy` 指已解密的 [`StudioCopy`](../../lib/studio/transfer/contracts.ts)，传输对象与磁盘上的 `.pioradata` 加密文件分开。口令留在本机渲染端。

| 动作 | 输入 | 返回 |
| --- | --- | --- |
| `copy.export` | `apps:[{id,tag}], notes?` | 从 `view=copies` 选择，重新核对标记，返回 `{format:"piora.studio.copy",version,saved,apps,notes}`。客户端随后加密保存。 |
| `copy.preview` | `copy` | `{token,saved,apps,notes}`。含各应用版本数、字段、步骤、行数、隐藏列数、模型和工具标志、日程、目标、资料索引与大小。 |
| `copy.restore` | `copy, token, selected, requestKey, notes?` | `selected` 为非空、不重复的应用下标，从 0 起。返回 `{ids,rows,notes,recovered?}`。只新建归档副本，不覆盖原应用。 |

明文对象限 24 MiB。最多 64 个应用，每个最多 256 个版本，合计最多 50,000 行、128 份笔记、2,000,000 个资料正文代码单元。`notes` 在导出和恢复时分别确认。口令、加密格式和授权剥离见[桌面协议](connections.md#加密文件)。

### 桌面管理手机连接

[连接注册表](../../lib/studio/registry.ts)共享一个临时监听器。下列动作全都限桌面，成功返回 [`PhoneState`](../../lib/studio/phone/types.ts)。手机网页不得直接调用这些动作。

| 动作 | 输入 | 约束 |
| --- | --- | --- |
| `phone.status` | 无 | 当前阶段、可选主机和 USB 能力，配对中的一次性内容仅在相应阶段出现。 |
| `phone.start` | `host, apps:[{id,revision,agendaRevision?}], language, launch?, control?, tools?, agenda?` | 主机取自可选列表，选择 1 至 8 个应用。任务权限默认关闭。日程模式 `view / complete` 需日程修订，不可与任务权限混用。 |
| `phone.usb` | `selection?` | 在回环连接尚未提交配对请求时，通过唯一一台已授权的 Android 打开页面。`selection` 是桌面选择 adb 文件的短期凭证。 |
| `phone.approve` | `challenge` | 电脑上再次核对手机显示的校验码。 |
| `phone.stop` | 无 | 关停当前连接，释放本次转发，返回空闲状态。 |

手机网页的地址、配对序列、各动作参数、撤销与过期见[手机协议](connections.md#手机网页协议)。示例和日志不要包含真实配对码或凭据。
