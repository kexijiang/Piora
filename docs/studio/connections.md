# 桌面文件、手机与临时授权

[规格总览](README.md) · [工作室接口](api.md) · [执行规则](execution.md) · [实机验收方法](verification.md#手机场景)

电脑保留工作区、应用和任务。手机浏览器通过一个单独的临时服务访问用户选定的内容。工作室打开后不会自动监听局域网。离开工作室页面和关闭手机连接是两个操作，结束分享时应使用「断开」。

## 三个入口各有什么权限

| 入口 | 使用者 | 允许的请求 | 生命周期 |
| --- | --- | --- | --- |
| `/api/studio` | 已进入 Piora 的本机客户端 | 应用、记录、任务、资料等。配对管理、加密副本和鸿蒙等另验桌面身份。 | 当前本机服务 |
| `window.piDesktop.studio` | 受信任的桌面主窗口 | 系统保存对话框，选择 Android SDK 工具 | 桌面进程 |
| 临时页面的 `POST /link` | 已打开临时地址的手机浏览器 | 申请配对、领取令牌、获准任务或日程操作、离开 | 待配对最多 5 分钟，批准后最多 8 小时，可以提前断开 |

[主窗口注册](../../desktop/src/main.ts)和[预加载桥](../../desktop/src/preload.ts)连接[两个 IPC 处理器](../../desktop/src/studio-ipc.ts)。[服务端注册表](../../lib/studio/registry.ts)同时最多维护一个手机连接。关闭或替换前需先结束原连接。

## 桌面 IPC

### 保存文件

调用 `window.piDesktop.studio.save(input)`，通道为 `pi:studio-save`。参数及校验见[桌面文件实现](../../desktop/src/studio-io.ts)。

| 输入 | 约束 | 处理方式 |
| --- | --- | --- |
| `{name,text}` | 文件名最长 240。仅 `csv / md / json / pioradata`。文本最多 128 MiB，加密文件另有限制。 | 检查文件名、扩展名和内容。加密副本先检查封装。 |
| `{name,office}` | 后缀与 `office.format` 相符，不能同时传 `text`。 | 只传选择条件，由主进程向自己的本机接口请求生成 Office 文件。 |
| `office.format=docx` | `id, revision, language, includeSources` | 按任务的版本导出报告。 |
| `office.format=xlsx` | `id, revision, language, snapshot, count, params` | 按记录快照、数量和筛选条件导出。 |
| `office.format=xlsx, batch=true` | `id, revision, language, includeInputs` | 按批次版本导出，明确是否附输入。 |

1. 校验请求来自受信任且仍存活的窗口。建议名会处理分隔符、控制字符和 Windows 保留名。系统对话框决定最终路径，用户可以取消。应用处于重启过程时生成 Office 文件可能失败。
2. Office 请求仅向本机 `/api/studio` 发送 `office.export`，带桌面身份，禁用重定向，超时 90 秒。检查响应类型、长度及 ZIP 文件头。文件大小为 32 字节至 32 MiB。网页不能指定其他下载地址或直接交给主进程一段 Office 文件内容。
3. 再次核对窗口和目标后缀。在同目录以独占方式新建临时文件，写入、刷新并关闭后再重命名。写入失败时尝试清理临时文件。
4. 完成返回 `true`，取消返回 `false`。Office 导出异常可返回 `{error}`，非法请求和其他异常也可能导致调用被拒绝。页面需要分别处理，不能在用户取消时显示「已保存」。

### 选择 Android 工具

`window.piDesktop.studio.selectAndroid()` 通过 `pi:studio-select-android` 打开本机文件选择器。取消或桌面凭据不可用时返回 `null`，成功返回 `{path,size,mtimeMs,expires,signature}`。它只指向选中的 SDK 工具。签名绑定原生路径、时间和文件大小，有效期 60 秒。文件变更、过期或桌面进程更换后应重新选择。

[USB 适配器](../../lib/studio/phone/usb.ts)接受由电脑确认的选择，或查找已配置的 `PIORA_STUDIO_ADB`、Android SDK 目录与平台工具路径。要求本地回环连接、尚未发出配对申请、恰好一台可用的已授权 Android 设备。创建仅针对本次端口的临时反向转发，打开手机浏览器的回环页面。不会安装应用。打开失败或断开时，核对匹配的转发再尝试清理。设备已经拔出时可能清理失败，需要在验收记录中单列。

Windows 的临时路径可能以短文件名显示。路径核对以系统解析后的完整物理路径为准。[原生选择测试](../../lib/studio/native.test.mjs)同时核对签名里保存的路径和验证器返回的路径。

## 加密文件

应用定义 `.piora.json` 适合复用表单和步骤。`.pioradata` 用于用户主动选择的应用数据迁移。两者之外，完整配置备份另走 [SQLite 快照恢复流程](storage.md#迁移与恢复)。

```mermaid
sequenceDiagram
    participant U as 电脑上的用户
    participant R as 工作室页面
    participant S as 本机工作室服务
    participant F as 系统文件对话框
    U->>R: 选择应用及是否附正文
    R->>S: copy.export 与已核对的标记
    S-->>R: 选定的明文对象
    R->>R: 口令加密
    R->>F: 仅提交文件名与加密文本
    F-->>U: 选择保存位置
    U->>R: 在目标电脑选择文件并输入口令
    R->>R: 解密并验证完整性
    R->>S: copy.preview
    S-->>R: 影响预览与凭证
    U->>R: 确认应用与资料范围
    R->>S: copy.restore
    S-->>R: 新建的归档应用 ID 与数量
```

- [明文对象](../../lib/studio/transfer/contracts.ts)格式为 `piora.studio.copy`。含最近记录槽位的定义使用格式 2，其余按格式 1 生成。应用版本中的材料用副本内下标引用。每条记录保留字段、备注、创建及修改时间。不会直接序列化整个本机绑定或原任务。
- [渲染端封装](../../lib/studio/transfer/envelope.ts)要求口令长度 10 至 256，不能全为空白或含未配对的代理码。使用随机 16 字节盐，以 PBKDF2、SHA-256 和 600,000 次迭代生成 256 位密钥。AES-GCM 使用随机 12 字节 IV、16 字节认证标签和固定前缀作为附加认证数据。
- 文件为 `PIORA-STUDIO-1.` 加标准 Base64，依次编码盐、IV、密文与认证标签。明文 JSON 最大 24 MiB。解密失败不能当作空数据继续，口令不随请求发送给服务端或 IPC。
- 预览和恢复仍会把解密后的对象交给本机服务校验。备份口令不保护正在运行的本机数据库。恢复预览列出历史字段、步骤、可能使用工具和模型的应用。副本以新 ID 归档，按需将选中的资料变为独立笔记。原项目、助手、模型、最近记录读取授权和触发规则都不会自动启用。

## 手机网页协议

入口见[临时服务](../../lib/studio/phone/server.ts)、[授权范围](../../lib/studio/phone/access.ts)和[手机网页](../../public/studio-phone/phone.js)。以下描述实现约定，示例不包含任何真实凭据。

### 连接与配对

```mermaid
stateDiagram-v2
    [*] --> off
    off --> pairing : 桌面选择应用并启动
    pairing --> pending : 手机提交配对码
    pending --> active : 电脑核准校验码
    active --> active : 手机领取令牌并请求获准数据
    pairing --> off : 超时、失败达上限或停止
    pending --> off : 超时、授权变化或停止
    active --> off : 离开、撤销、到期或服务退出
```

- 桌面 `phone.start` 只接受 `phone.status` 列出的地址。回环为 `127.0.0.1` 上的 HTTP，适用于本机或 USB。局域网仅在所选本机私有 IPv4 接口上提供 HTTPS，使用[临时自签名证书](../../lib/studio/phone/certificate.ts)。核对电脑显示的指纹，无法验证时停止并改用 USB。浏览器信任提示与网络可达性需在目标环境实测。
- 仅提供 `GET /`、`GET /phone.js`、`GET /phone.css` 和 `POST /link`。检查 Host，POST 还需与当前服务一致的 Origin。若带 `Sec-Fetch-Site` 则必须为 `same-origin`。正文类型为精确的 `application/json`，最大 64,000 字节。无通用代理、任意文件路径或命令执行端点。
- 手机页面存储在[静态目录](../../public/studio-phone/)。配对信息和连接令牌只在当前网页的会话存储中使用，服务端凭据随监听器销毁。链接和二维码只指向本次入口，不能单凭地址获得数据。
- 配对时输入 8 位码。错误返回 401，累计 5 次错误后关闭。正确后原码失效，手机与电脑显示同一个 6 位校验码。电脑确认后才允许领取令牌。`active` 表示电脑已同意，手机仍需完成领取。配对等待包含在原 5 分钟内，批准后从批准时间起算 8 小时。
- 请求成功时返回 JSON，失败时返回 `{error}`。未授权或链接失效返回 403，状态过期时可能返回 409。超限时返回 429。每自然分钟最多 120 次已授权业务请求，其中 `run / complete / undo` 合计最多 30 次。

| `POST /link` 的 `action` | 所需输入 | 返回与行为 |
| --- | --- | --- |
| `pair` | `code`，保留开头的零 | `{claim,challenge}`。电脑上使用 `phone.approve` 确认匹配的校验码。 |
| `claim` | 上一步的 `claim` | 等待中为 `{pending:true}`。批准后返回 `{token}`，领取凭证随即失效。 |
| `leave` | 已领取的访问凭据 | `{ok:true}`，随后断开。 |
| `overview` | 已领取的访问凭据，`pages?` | 根据本次授权返回下方两类结果中的一种。 |

`pair` 与 `claim` 之后的请求使用 `Authorization: Bearer <token>`。等待确认时网页约每秒轮询一次，连接后约每 2.5 秒更新，单次请求超时 9 秒。连续 3 次轮询失败时页面结束当前连接显示。电脑端的实际授权状态应以 `phone.status` 为准，必要时在电脑上主动断开。

### 任务模式

默认只读。`launch` 控制能否发起，`control` 控制能否答复、暂停、继续或取消。若允许操作带智能体的应用，桌面还必须明确勾选 `tools`。手机发起、答复或继续此类任务时要再次确认 `allowTools:true`。工作室不会把原会话里的工具审批转交给手机。

| 手机动作 | 输入与权限 | 响应 |
| --- | --- | --- |
| `overview` | `pages?={review?,active?,recent?}`，各页从 0 起 | `{control,launch,paging,apps,runs}`。每组最多 8 条。只有可发起时才提供表单字段。 |
| `run` | `launch`，`appId, revision, key, inputs, allowTools?` | `{id}`，`revision` 为当前共享的应用版本，来源记为 `mobile`。 |
| `answer` | `control`，`id, revision, answer, allowTools?` | `{id}`，`revision` 为任务修订。问题超出可见长度需回电脑答复。 |
| `pause` | `control`，`id, revision` | `{id}`。执行中的暂停遵循步骤边界。 |
| `resume` | `control`，`id, revision, allowTools?` | `{id}`。预算不足需在电脑处理。 |
| `cancel` | `control`，`id, revision` | `{id}`。停止后不能撤销已经完成的外部操作。 |

只列出共享应用对应版本的任务。待处理、活跃和最近完成或取消的任务分组分页。接力和批次任务在计数前就排除。卡片包含步骤名、进度、是否跳过和有限的预览。等待提问只在有控制权时显示，已完成回执只预览允许的结果类型，最多 2,000 个代码单元。完整且未截断的报告才标记为可排版。资料检索原文、命令明细、完整会话 ID、内部错误和中间步骤输出没有单独的远程读取入口。最终正文仍可能包含用户填写的敏感内容，应先检查要共享的应用。

### 日程模式

`agenda=view` 和 `agenda=complete` 都不能同时开启任务授权。应用修订、归档代次和日程修订必须有效。允许勾选还需要不同的标题列和状态列、完成值，且没有活动的表格变化规则监听该应用。详见[日程控制](../../lib/studio/phone/agenda.ts)。

下图展示同一件「交第三章校样」在两次配对中的变化。前两张是允许勾选的连接，第三张是断开、在桌面撤销完成、再按只读权限配对后的结果。主题由测试浏览器选择，与权限无关。

| 已授权勾选 | 完成后可撤销 | 重新配对，只读 |
| --- | --- | --- |
| [![待办旁有完成按钮](images/agenda-can-complete.png)](images/agenda-can-complete.png) | [![今天已无待办，上方提示已同步到电脑并可撤销](images/agenda-completed.png)](images/agenda-completed.png) | [![只读连接只列出日程和状态，没有完成按钮](images/agenda-read-only.png)](images/agenda-read-only.png) |

图片来自 [`studio-phone-calendar`](../../scripts/desktop-e2e/scenarios/studio-phone-calendar.mjs) 的本机浏览器复测，分别使用 390 和 320 像素宽的触摸视口。Android 实机记录见[验收边界](acceptance.md#手机实机与待补验收)。

| 手机动作 | 输入 | 返回与限制 |
| --- | --- | --- |
| `overview` | `pages?={period?,offset?}` | `{agenda,today,counts,active,offset,limit,rows}`。只在已共享应用内统计逾期、今天和未来七天，每页 6 行。只读行只含应用名、标题、日期、状态和截断标志。 |
| `complete` | `appId, id, revision, permit` | 可勾选行才返回操作凭证。校验本次连接、电脑日期、应用、记录修订和当前可见范围。只改预定义状态列。成功返回 `{ok:true,undo}`。 |
| `undo` | `appId, permit`，这里的 `permit` 为上一步 `undo` | 仅撤销该连接最近一次仍有效的手机勾选，返回 `{ok:true}`。电脑上已发生其他手动修改时重新核对。 |

日程不返回整行、备注和任务正文。空标题或截断标题不发给手机可用的勾选凭证。跨过电脑本地午夜后，旧的勾选凭证不可继续使用，先刷新。

### 断开与回归

停止共享、已分享应用被编辑或归档、授权失效、连接到期时，服务清理内存凭据并关闭监听和连接，尝试撤销本次 USB 转发。开发桌面退出时还会请求 `phone.stop`，因为开发 Web 进程可能单独存活。异常退出后仍需实际核对端口及转发状态。

| 需要确认的行为 | 可复现证据 |
| --- | --- |
| 窗口选择、文件格式、签名、过期、文件变化 | [原生文件测试](../../lib/studio/native.test.mjs)、[Office 生成测试](../../lib/studio/publishing.test.mjs) |
| 备份口令、内容变化、选项与重放 | [迁移测试](../../lib/studio/transfer.test.mjs)、[HTTP 限制测试](../../lib/studio/transfer-route.test.mjs) |
| 配对、拒绝越权、断开和撤销 | [手机连接测试](../../lib/studio/phone.test.mjs)、[日程测试](../../lib/studio/phone-agenda.test.mjs) |
| 320 像素回执、键盘、表单与断开 | [手机浏览器回归](../../lib/studio/phone-receipt.browser.test.mjs)，使用本机回环页面 |
| Android USB、Chrome、原生选择器与清理 | [实机复测说明](verification.md#手机场景)。环境与已执行范围见[验收记录](acceptance.md)。 |
