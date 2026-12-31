# 侧栏客户端插件

侧栏支持用户手动启用的本地 ESM 插件。插件在项目和会话列表下方显示内容，切换至活动视图时随项目列表一起隐藏。无需改动 Piora 源码或重新构建。已有的 Pi 聊天挂件和 DSH 独立窗口继续使用各自的接口。

## 试用会话概览

1. 在 Agent 数据目录下建立 `piora/sidebar-plugins/overview/`。默认数据目录为 `~/.pi/agent`，设置了 `PI_CODING_AGENT_DIR` 时使用该目录。
2. 将[示例 client.js](../examples/sidebar-plugins/overview/client.js) 复制到 `overview/`。
3. 在 `piora/sidebar-plugins/enabled.json` 的 JSON 数组中加入 `"overview"`。首次使用时可直接写入 `["overview"]`，文件使用 UTF-8 编码。
4. 刷新窗口，选择任一会话。点击「会话概览」中的按钮可展开会话数量，切换会话时会收起。当前没有可见会话时，示例面板隐藏。

![侧栏下方的会话概览面板显示当前标题和会话数量](assets/sidebar-plugin-overview.png)

移除数组中的插件 ID 并刷新即可停用。只启用你信任的本地客户端。启用的插件可以读取当前侧栏已加载的所有未归档会话摘要，包括其他项目的会话名称。

侧栏会先获取会话归档标记，成功后才启动插件。首次读取失败时，普通会话列表仍可使用，插件保持关闭。

## 试用状态与动作

1. 将 [refresh 示例目录](../examples/sidebar-plugins/refresh) 复制到 Agent 数据目录的 `piora/sidebar-plugins/refresh/`，在 `enabled.json` 数组中加入 `"refresh"` 并刷新窗口。
2. 在复制后的目录运行 `node consumer.mjs`。它每半秒查看一次收件箱。只启动一个消费者，按 Ctrl+C 停止。也可在点击按钮后运行 `node consumer.mjs --once` 单次处理。
3. 点击「本地状态」中的「刷新状态」。示例消费者核对动作后将当前 UTC 时间写入 `state.json`，侧栏会自动显示结果。

![刷新后显示本地消费者写回的时间](assets/sidebar-plugin-refresh.png)

### 状态读取

本地程序将可公开给插件的 JSON 值写入插件目录下的 `state.json`，建议同目录写临时文件再重命名。插件每次访问 `host.state` 都得到自己状态的独立副本。文件不存在、无效、超过 4 KiB 或为链接时返回 `null`。请勿存放凭据、验证码或私密数据。

首次加载随客户端下发状态。启用插件后，可见页面每 2.5 秒通过 `GET /api/plugins/sidebar?states=1` 读取状态，恢复可见时立即检查。状态变化时只通知对应插件并重绘。请求超过 3 秒或失败时保留上一次快照，下一轮重试。没有启用插件时不轮询。

### 按钮动作

在插件目录的 `actions.json` 中显式列出动作，例如 `["refresh"]`。名称以小写英文字母开头，后续可用小写字母、数字、连字符和下划线，最长 48 字符。未配置时不允许提交动作。按钮回调可以同步或异步返回以下对象。

```js
React.createElement("button", {
  onClick: () => ({ run: "refresh", payload: null }),
}, "刷新状态")
```

宿主从点击来源确定插件 ID，向 `POST /api/plugins/sidebar/action` 提交 `{ plugin, action, payload }`。服务端检查同源、启用列表和本插件动作白名单。白名单、请求体、最终收件箱各限 4 KiB（UTF-8 字节数）。服务端只在该插件目录内原子发布 `inbox.json`，不会加载插件代码或执行命令。

```json
{"nonce":"42b49d06-3d14-45b0-b588-2ea3aed91498","issuedAt":1798624800000,"action":"refresh","payload":null}
```

每个插件只有一个待处理位置。HTTP 202 表示动作已写入，409 表示收件箱已占用。发布依赖文件系统支持同目录硬链接。请求超过 3 秒或提交失败时面板会提示检查状态，宿主不会自动重发。

Pi 扩展或本地程序负责轮询并再次校验动作和参数，处理完成后更新状态并移除已处理的收件箱。对有副作用的操作，按 `nonce` 去重并检查 `issuedAt`（Unix 毫秒时间戳）是否过期。不要将参数当作命令或文件路径执行。插件只能通过按钮发起动作，不能在初始化或状态监听器中自动提交。

## 客户端协议

`client.js` 是单文件 ES 模块，默认导出 `activate(host)`，可以异步完成初始化。将依赖打包进同一文件。宿主提供以下成员。

| 成员 | 用途 |
| --- | --- |
| `register("sidebar.section", section)` | 初始化时注册面板。每个插件最多 8 个，按 `order` 升序排列，同序再按插件和面板 ID 排列。 |
| `sessions.list()` | 返回当前摘要数组的副本。每项只有 `id`、`name`、`messageCount`，无自定义标题时名称为空。 |
| `session.current()` | 返回已选会话的摘要副本，无匹配时返回 `null`。 |
| `state` | 当前插件的 `state.json` 副本，无可用状态时为 `null`。 |
| `events.on(name, listener)` | 监听 `sessions.changed`、`session.changed`、`locale.changed`、`state.changed`。返回取消订阅函数。回调可读到新快照。 |
| `i18n.locale` 和 `i18n.t({ "zh-CN": "标题", en: "Title" })` | 读取当前语言，缺少译文时回退到英文。 |
| `theme.text`、`theme.muted`、`theme.accent` | 可传入 `style.color` 的宿主主题变量，随页面主题更新。 |
| `React` | 宿主提供与应用同版本的本地 React。用 `React.createElement` 构造视图，支持 Fragment 和纯函数组件。 |

面板必须有插件内唯一的 `id`（1–64 个字母、数字、下划线或连字符）、`title`（最多 100 字符）和同步的 `render()`。可选的 `order` 默认为 0，`visible` 默认为 true。标题和可见性也可用无参函数计算。快照变化或按钮回调完成时宿主重新请求视图，可用闭包保存面板状态。

## 渲染与隔离

每个插件在独立 Worker 中加载。宿主用沙箱 iframe 分隔来源，通过专属消息通道传递摘要和视图。仅在宿主 React 树中渲染文本、数组及 `div`、`span`、`p`、`strong`、`small`、`em`、`ul`、`li`、`br`、`button`。按钮的 `onClick` 不接收 DOM 事件。首版不支持 Hooks、任意 HTML、全局 CSS、外部网络请求或直接访问页面和宿主存储。

插件 ID 以小写英文字母开头，其余为小写字母、数字或连字符，最长 48 字符。启用列表上限为 4 KiB，最多加载 8 个客户端，每个上限 128 KiB。宿主不扫描项目或跟随插件目录链接。初始化超过 5 秒或后续响应超过 3 秒时，宿主移除该插件的执行环境并显示不可用提示。修正文件后刷新重试。
