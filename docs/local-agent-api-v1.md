# Piora 本机 Agent API v1

第三方常驻插件可以通过这个接口将微信 iLink Bot 等客户端接入 Piora。一个插件进程管理一份登录状态和一条长轮询，按允许的用户标识保存会话 ID。启动插件无需给每个聊天安装扩展，也无需读取 Piora 桌面令牌。可直接引入[无依赖 Node 客户端](../examples/agent-api-v1/client.mjs)。

## 启用和停用

默认关闭。仅在可信工作区中启用。先在工作区之外创建一份只允许当前系统用户读写的 JSON 配置。使用本地随机生成的 32 字节密钥，编码成 64 个十六进制字符。插件保管这段文本，Piora 只接收文本的 SHA-256 小写十六进制摘要。不要把原密钥、聊天记录或审批内容放到仓库和日志里。

```json
{
  "version": 1,
  "workspace": "D:\\Projects\\example",
  "port": 43171,
  "tokenSha256": "<填入令牌文本的64位小写十六进制摘要>"
}
```

在 Piora 启动进程环境中把 `PIORA_AGENT_API_CONFIG` 指向该文件的绝对路径，彻底退出后重新启动。移除这个变量并重启即可停用。轮换令牌需更新摘要并重启。端口取 1024 到 65535，选择未被占用的端口。监听地址固定为 `127.0.0.1`，配置无效时不会开放接口。

请求使用 `http://127.0.0.1:<port>/v1`，每次都发送 `Authorization: Bearer <token>`。仅支持本机原生客户端，拒绝带 Origin 或 Sec-Fetch-Site 的请求。请求体为 JSON 对象，最大 16 MiB。令牌持有者可以访问指定目录的普通会话、发送消息并决定单次工具审批。这等同于授予该插件实际操作权限。会话目录筛选不限制工具本身能访问的文件，工具仍遵循原会话的权限。不要配置端口转发或放到反向代理后面。

## 插件接入点

| 方法和路径 | 行为 |
| --- | --- |
| GET /v1 | 查询版本和能力 |
| GET /v1/sessions | 返回当前运行配置内，工作目录与授权目录相同的普通会话 ID 和名称。排除团队托管、定时任务、无项目聊天和身份私聊 |
| POST /v1/sessions | 接受 `{}` 或 `{"name":"讨论"}`，在授权目录新建会话，返回 `{"id":"…"}` |
| GET /v1/sessions/{id} | 选择并恢复会话，返回 ID 和当前待答卡片。每个请求显式指定 ID，其他客户端的选择不受影响 |
| POST /v1/sessions/{id}/messages | 提交 `message` 和 `idempotencyKey`。返回 202、`commandId` 和接收状态。消息重投使用相同的幂等键 |
| GET /v1/sessions/{id}/events | 订阅 SSE。连接时重放未完成的卡片，随后发送 ready。断线后重新订阅，历史文本不会重放 |
| POST /v1/sessions/{id}/answers | 单次审批传 `{"id":"…","confirmed":true}` 或 false。提问传 `{"id":"…","answers":{"name":["小明"]}}`。仅第一个有效回答生效 |

消息默认按字面文本处理。显式传 `inputMode: "auto"` 才解析斜杠命令，沿用 Piora 输入框的命令路由。可传 `uiLocale` 为 `zh-CN` 或 `en`。可选 `images` 的每项为 `{type:"image",mimeType:"image/png",data:"…"}`，data 使用纯 Base64，支持 PNG、JPEG、GIF 和 WebP。禁止传本地文件路径、变更工具权限或直接下发内部 RPC。幂等键由 1 至 180 个英文字母、数字、点、下划线、冒号和连字符组成。

事件均为单行 JSON 的 SSE data 帧。可见正文增量为 `delta.text`，每条助手消息结束时发 `reply.text`。客户端可选择只转发 reply，以免和增量重复。另有 `prompt_started`、`prompt_done`、`prompt_error`、`approval`、`questions` 和 `resolved`。审批只允许通过一次或拒绝，不能授权永久放行。收到 resolved 后撤下对应卡片。服务端不会转发思考过程或原始工具结果。

```js
import { createAgentClient } from "./examples/agent-api-v1/client.mjs";

const api = createAgentClient({ port: 43171, token: process.env.BRIDGE_TOKEN });
const id = await api.create("微信会话");
const chat = api.select(id);
const controller = new AbortController();
for await (const event of chat.events(controller.signal)) {
  if (event.type === "ready") {
    await chat.send({ message: "你好", idempotencyKey: "example-1" });
  } else if (event.type === "reply") {
    // 转发给已授权且仍绑定此会话的用户。
  } else if (event.type === "prompt_done" || event.type === "prompt_error") {
    break;
  }
}
```

400 表示请求格式或字段不正确，401 表示令牌无效，403 表示来源不允许，404 表示资源不存在或不属于该工作区，409 表示卡片已关闭或会话已变化，413 表示超出请求上限，503 表示工作区身份已变化或应用等待重启。客户端应忽略不认识的新增字段和事件。破坏兼容性的变更使用新的版本路径。

## 微信桥的职责

扫码、登录状态、微信用户白名单、会话绑定、附件下载、限流和 iLink 长轮询由外部插件负责。发消息和批准操作前均须验证发送人，切换会话时取消旧订阅并丢弃旧卡片。插件只将当前绑定会话的结果转给该用户。v1 提供宿主接口与客户端示例，不包含微信登录界面、任意文件传输或常驻微信进程。
