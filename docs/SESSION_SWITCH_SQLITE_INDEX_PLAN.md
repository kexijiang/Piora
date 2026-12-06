# Piora 会话切换与大会话加载优化方案（Codex 改良版）

> **状态**：规划中（可直接交由 Codex 分阶段实施）
>
> **目标场景**：会话数量很多（1,000～5,000+ 个会话）且单个会话很大（20～200 MB / 10,000～30,000+ 条 JSONL 记录）时的**秒级切换、零阻塞冷启、平滑滚动与低内存占用**。

---

## 1. 背景与当前瓶颈定位

当前 Piora 已具备虚拟列表（`components/VirtualList.tsx`）、内存目录索引（`lib/session-catalog-index.ts`）、Worker 线程历史读取（`lib/read-worker.ts`）、以及 `deferThinking` / `deferMedia` 基础优化，但**切换会话**仍存在 5 处叠加在关键路径上的核心瓶颈：

1. **全量 `view=transcript` 退化**：`lib/chat-history-client.ts` 目前固定请求 `view=transcript` 而非已实现的分页接口 `view=chat`。每次点击（及 `TaskRow.tsx` 悬停 200ms 预取）都会：
   - 在 `lib/read-runtime/session-history.mjs` 冷读时全扫 `.jsonl` 建索引，再对所有可见节点**第二次 `readSync` + `JSON.parse`**；
   - 未裁剪大 `toolResult` 文本、大 `toolCall.input`（如 `write`/`edit` 全文）与用户消息内联 base64 图片；
   - 运行中会话在 `app/api/sessions/[id]/route.ts` 走主线程同步 `buildSessionTranscript`（无分页、无 Worker、无 ETag）；
   - 前端 `readChatHistorySnapshot` 执行 `response.text()` + `JSON.parse()` + `new Blob([body]).size`（双倍内存拷贝）。
2. **纯内存索引冷启重扫 & 追加重算全文件 SHA-256**：
   - `SessionCatalogIndex` 仅存内存（且 `firstMessage` 未截断即计入 32 MB 缓存预算），应用重启需在主线程逐行重扫全部 `.jsonl`；
   - `session-history.mjs` 的 Worker 索引仅缓存 24 个文件 / 150,000 条，频繁切换大会话会反复淘汰重扫；
   - 文件追加 1 条消息时，`SessionCatalogIndex` 与 `session-history.mjs` 均会**重读整个旧前缀并重算 SHA-256**（$O(\text{fileSize})$）。
3. **切页请求风暴 + 空闲 SSE 抢占 HTTP/1.1 6 连接池**：
   - 切一次会话会集中发出 `transcript`、`state`、`models`、`tool-reviews`、`permissions`、`workflow`、按每 80 条循环请求的 `submissions?view=timings`（`hooks/useChatCommandOperations.ts`），以及**对空闲历史会话也建立的 `EventSource(?scope=commands)` 长连接**；
   - 浏览器对同源 `localhost` HTTP/1.1 仅有 6 个并发连接上限，请求互相排队，且 `sessionHydrating` 锁定输入框直到全量历史与状态都返回。
4. **单 Worker 同步串行队头阻塞**：
   - `lib/read-worker.ts` 全局仅有 1 个 `__pioraReadWorker` 执行同步 `readHistory()`，悬停预取大会话会堵死紧随其后的真实点击与点查（`sessionEntry` / `sessionStats`）。
5. **前端收到消息后的冗余主线程开销 & 侧栏同步 I/O**：
   - `components/message-view/ToolCallBlock.tsx` 在诊断面板折叠时仍无条件 `safeJson({ input, result })`；
   - `components/ChatHistory.tsx` 的 `prepareChatHistory` 依赖 `expanded`，展开任意折叠项都会全量重算；
   - `lib/session-reader.ts` → `lib/worktree.ts` 在 60s 缓存过期后无上限并发 spawn `git rev-parse`；`app/api/sessions/route.ts` 每次请求同步调用 `listRooms()`（含 `readFileSync` 与 `mkdirSync`）。

---

## 2. 架构设计：Codex 改良版（Index-Only SQLite + 分层分页协议）

### 2.1 借鉴 Codex 的精髓，避开 Codex 的坑

OpenAI Codex 通过 `state_*.sqlite`（目录库）+ `thread_history_*.sqlite`（增量 `next_rollout_byte_offset` 投影）+ `history_mode=paginated`（两级按需加载）解决了大会话卡顿；但 Codex 将完整消息正文复制进 SQLite 导致了磁盘翻倍、孤儿行、以及投影卡死时 UI 空白（`rollout_db_parity`）。

**Piora 采用“改良版 Codex”架构**：

- **`.jsonl` 始终是唯一真相源**，不改变 Pi SDK 写入格式。
- **SQLite 只存“轻量目录 + 行字节偏移索引”，绝不复制大正文/base64**：
  - 直接复用项目已广泛使用的 Node 内置 **`node:sqlite`（`DatabaseSync`）**（零第三方 C++ 原生依赖，兼容 Electron 45 & Node >= 22.19.0，参考 `desktop/src/clipboard-database.ts` 与 `desktop/src/analytics-store.mts`）。
  - 数据库路径：`<agentDir>/piora/session-index.sqlite`（支持 `PIORA_SESSION_INDEX_DB` 环境变量供测试隔离），开启 `WAL` + `synchronous=NORMAL` + `busy_timeout=3000` + `cache_size=-16384` + `mmap_size=268435456`。
  - 索引损坏、版本升级或被删除时**自动静默重建**，永不阻塞会话打开。
- **保留“可浏览完整分支（含压缩前历史）”的产品语义**：
  - 此前 `86c4e1552` 从 `view=chat` 切回 `view=transcript` 是因为旧版 `view=chat` 在 `compaction` 处截断了历史。
  - 新版分页默认遍历**完整活跃分支（`leaf -> root`，仅在 `sideBoundaryDepth` 停止）**，同时仍保留 `compaction` 标记以准确计算上下文窗口占用，兼顾“完整历史可见”与“首包有界 `< 256 KiB`”。

### 2.2 端到端数据流

```mermaid
flowchart TD
  UI["前端点击/切换会话"] --> Prefetch["客户端 LRU 缓存<br/>(每会话首包 < 256 KiB, 最多 40 会话)"]
  Prefetch -->|命中| InstantPaint["首帧立即渲染 + 后台 ETag 校验"]
  Prefetch -->|未命中| Parallel["仅发 2 个并行请求"]
  Parallel --> PageAPI["GET /api/sessions/:id?view=chat&includeCompacted=1<br/>(尾部 40 轮 / 256 KiB + timeline + deferred payloads)"]
  Parallel --> BundleAPI["GET /api/sessions/:id/state?view=chat&include=bundle<br/>(runtime + workflow + permissions + toolReviews + 当前页 timings)"]
  PageAPI --> HiWorker["高优 Read Worker<br/>(交互点击 / 点查专用)"]
  HiWorker --> SQLite["session-index.sqlite<br/>(sessions + session_entries 偏移索引)"]
  SQLite --> Catchup["O(1) 增量追赶<br/>(size > offset 且头尾 4KB 哈希一致 -> 仅扫新增末尾)"]
  Catchup --> Pread["按 (byte_offset, byte_length)<br/>单趟 pread 原 .jsonl 目标几十行"]
  Pread --> Project["裁剪 >4KB toolResult/input & 用户 base64 图片"]
  Project --> PageAPI
  Hover["侧栏悬停预取 / 目录刷新"] --> LoWorker["低优 Background Worker<br/>(不阻塞真实点击)"]
  LoWorker --> SQLite
```

### 2.3 量化性能目标

| 指标场景 | 当前典型耗时 | 目标值 |
| --- | --- | --- |
| 冷切 30,000 条 / ~50 MB 会话（首次无 SQLite 索引） | 1,500～5,000+ ms | 单趟建索引并直接返回尾页，主线程事件循环阻塞 `< 25 ms` |
| 温切 30,000 条 / ~50 MB 会话（已入 SQLite 偏移索引，客户端无缓存） | 800～3,000 ms（淘汰后全扫+双解析） | **P95 `< 80 ms`**，首包体积 **`<= 264 KiB`** |
| 热切最近访问过的大会话（命中客户端缓存 + 304 校验） | 超 16 MB 拒收重拉 | **首帧 `< 20 ms`**，304 校验 **`< 15 ms`** |
| 50 MB 会话追加 1 条新消息后再次切换 | 重读 50 MB 算 SHA-256 | **$O(1)$ 头尾 4 KB 锚点校验 + 仅读新增字节，`< 20 ms`** |
| 切会话并发 HTTP/SSE 数量（空闲历史会话） | 7～10+ HTTP + 1 空闲 SSE | **1～2 HTTP + 0 空闲 SSE** |
| 2,500 个会话重启后侧栏冷启列表 | 数秒～十几秒（主线程全扫 + 并发 `git.exe`） | **SQLite 直出 `< 150 ms`**（后台低优异步增量校验） |

---

## 3. SQLite Schema 与增量同步规范

新增模块位于 `lib/read-runtime/session-index-db.mjs`（ESM，可被 Read Worker 直接导入，同时 `next.config.ts` 的 `./lib/read-runtime/*.mjs` 与 `scripts/archive-web-runtime.mjs` 的 `read-runtime` 已自动打包解包）。

### 3.1 表结构（Schema Version 1）

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 3000;
PRAGMA cache_size = -16384;
PRAGMA mmap_size = 268435456;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- ('schema_version', '1')

CREATE TABLE IF NOT EXISTS sessions (
  path_key TEXT PRIMARY KEY,           -- 归一化相对路径（相对于 sessionsRoot）或外置路径标识，避免迁目录失效
  rel_path TEXT NOT NULL,
  session_id TEXT NOT NULL,
  dev INTEGER NOT NULL,
  ino INTEGER NOT NULL,
  birthtime_ms REAL NOT NULL,
  file_size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  ctime_ms REAL NOT NULL,
  indexed_byte_offset INTEGER NOT NULL, -- 仅推进到最后完整 '\n' 结尾行
  head_hash_4k TEXT NOT NULL,           -- 前 min(4096, indexed_byte_offset) 字节 SHA-256
  tail_hash_4k TEXT NOT NULL,           -- [max(0, indexed_byte_offset-4096), indexed_byte_offset) SHA-256
  generation TEXT NOT NULL,             -- 重建时变更；纯追加时保持稳定（保证分页 cursor 有效）
  header_json TEXT NOT NULL,            -- 原始 session header JSON（不含消息）
  cwd TEXT NOT NULL DEFAULT '',
  project_root TEXT,                    -- 缓存解析后的 projectRoot
  worktree_branch TEXT,
  project_checked_at INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  parent_session_path TEXT,
  created_ms INTEGER NOT NULL,
  last_activity_ms INTEGER NOT NULL,
  first_message_preview TEXT NOT NULL DEFAULT '', -- 严格截断 <= 240 字符
  message_count INTEGER NOT NULL DEFAULT 0,
  leaf_entry_id TEXT,
  prompt_binding_json TEXT,
  stats_json TEXT NOT NULL,             -- 增量累加的 SessionStats 汇总（含 known/unknown/cost/tokens/counts）
  last_usage_json TEXT,                 -- 最近一条有效 assistant usage + entry_id，供上下文估算
  last_compaction_entry_id TEXT,
  last_compaction_first_kept_id TEXT,
  unsupported INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_id ON sessions(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_activity ON sessions(last_activity_ms DESC, mtime_ms DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_cwd ON sessions(cwd);

CREATE TABLE IF NOT EXISTS session_entries (
  path_key TEXT NOT NULL REFERENCES sessions(path_key) ON DELETE CASCADE,
  seq INTEGER NOT NULL,                 -- 文件中出现顺序（从 0 递增）
  entry_id TEXT NOT NULL,
  parent_id TEXT,
  depth INTEGER NOT NULL,               -- 树深度（根子节点为 1）
  entry_type TEXT NOT NULL,             -- message / compaction / branch_summary / custom_message / model_change / thinking_level_change / custom / session_info
  role TEXT,                            -- user / assistant / toolResult / bashExecution / custom / system / null
  is_visible INTEGER NOT NULL DEFAULT 0,
  is_turn_start INTEGER NOT NULL DEFAULT 0,
  is_compaction INTEGER NOT NULL DEFAULT 0,
  is_side_boundary INTEGER NOT NULL DEFAULT 0,
  is_deleted_user INTEGER NOT NULL DEFAULT 0,
  side_boundary_depth INTEGER NOT NULL DEFAULT 0,
  compaction_entry_id TEXT,
  retained_depth INTEGER,
  model_provider TEXT,
  model_id TEXT,
  changed_from_provider TEXT,
  changed_from_model_id TEXT,
  thinking_level TEXT,
  prev_visible_entry_id TEXT,           -- 活跃链上前一个可见节点（便于 O(k) 倒序翻页）
  latest_model_change_entry_id TEXT,    -- 链上最近一个有效 model_change 节点
  has_previous_reply INTEGER NOT NULL DEFAULT 0,
  timestamp_ms INTEGER,
  byte_offset INTEGER NOT NULL,
  byte_length INTEGER NOT NULL,
  user_preview TEXT,                    -- 仅 role='user'（且非 deleted）存前 120 字符单行预览，直供 ChatMinimap
  client_prompt_id TEXT,
  PRIMARY KEY (path_key, entry_id)
);

CREATE INDEX IF NOT EXISTS idx_entries_path_seq ON session_entries(path_key, seq);
CREATE INDEX IF NOT EXISTS idx_entries_path_visible_depth ON session_entries(path_key, is_visible, depth DESC);
CREATE INDEX IF NOT EXISTS idx_entries_path_prompt ON session_entries(path_key, client_prompt_id) WHERE client_prompt_id IS NOT NULL;
```

### 3.2 $O(1)$ 增量同步与一致性协议

对任意文件 `filePath` 调用 `ensureIndexed(db, fd, filePath, stat, check)` 时：

1. **命中未变快路径（0 磁盘读）**：
   - `row.dev === stat.dev && row.ino === stat.ino && row.birthtime_ms === stat.birthtimeMs && row.file_size === stat.size && row.mtime_ms === stat.mtimeMs && row.ctime_ms === stat.ctimeMs && row.indexed_byte_offset === stat.size`
   - 直接返回 SQLite 元数据行，**不读 `.jsonl` 任何字节**。
2. **追加快路径（$O(1)$ 校验 + 仅扫新增末尾）**：
   - 条件：`sameFile(row, stat) && stat.size > row.indexed_byte_offset && row.indexed_byte_offset > 0 && row.unsupported === 0`；
   - 仅 `pread` `[0, min(4096, indexed_byte_offset))` 与 `[max(0, indexed_byte_offset - 4096), indexed_byte_offset)` 两段共 `<= 8 KiB` 校验 `head_hash_4k` 和 `tail_hash_4k`；
   - 匹配则从 `row.indexed_byte_offset` 扫描到 `stat.size`，将新增行在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内插入 `session_entries` 并增量更新 `sessions`（保留原 `generation`）；
   - 注意：**任何不以 `\n` 结尾的尾部残行不计入 `indexed_byte_offset`**（与现有 `aligned` 语义一致），防止并发半行写入污染索引。
3. **重写/冷建路径**：
   - 校验不匹配或无记录 → 从 `offset = 0` 单趟流式扫描；
   - **冷扫合并优化**：如果此次触发源是“拉取尾页（`sessionPage`）”，扫描期间在环形缓冲区顺手保留最后 `<= 256 KiB / 180 行` 的原始解析对象，建完索引后若目标正是最新尾页则直接返回，**消灭第二次 `readSync + JSON.parse`**。
4. **并发变更保护**：
   - 扫描/读页结束前再次 `fstatSync(fd)` 比对 `fileRevision`；若期间文件发生变化则不提交脏状态，返回 `{ stale: true }` 由上层重试一次（与现有 409 重试逻辑兼容）。
5. **降级与自愈**：
   - 若 `DatabaseSync` 打开失败（例如权限异常、磁盘损坏 `SQLITE_CORRUPT`）或设置 `PIORA_SESSION_INDEX_MODE=memory`，安全隔离损坏库文件（rename `.corrupt.<ts>` 后重建一次；若仍失败则透明回退到原内存索引），**绝不导致会话不可用**。

---

## 4. 分阶段实施计划（5 个独立可验证 Milestone）

> **模块化红线（严格遵守 `AGENTS.md`）**：
> - 禁止继续向 >800 行大文件（`components/AppShell.tsx`、`hooks/useAgentSession.ts`、`components/ChatWindow.tsx`、`components/ChatInput.tsx`、`desktop/src/main.ts`）堆砌大段新逻辑；新增功能必须抽离为独立子模块（如 `lib/session-index/`、`lib/read-runtime/`、`hooks/session/`）并通过窄接口接入。
> - 禁止在开发目录运行 `next build`，禁止本地构建发布包。
> - 避免新增零散 `globalThis.__*` 键，统一由 `lib/read-worker.ts` 或 `lib/session-index/registry.ts` 管理并保证清理路径完整。

---

### Milestone 1：SQLite 偏移索引底座 + 双通道 Worker + 侧栏 I/O 解堵

**目标**：建立持久化偏移索引，消除重启全扫、全文件 SHA-256 重算、单 Worker 队头阻塞、以及侧栏 `git.exe` / `listRooms()` 阻塞。

#### 1.1 新增 / 修改文件
- **新增** `lib/read-runtime/session-index-db.mjs`
  - 封装 `DatabaseSync` 打开、Schema 初始化与迁移、损坏自愈、`ensureIndexed`（含头尾 4 KB $O(1)$ 校验）、单趟冷扫尾页缓存、以及按 `prev_visible_entry_id` 倒序查询分页/时间线/单条偏移/receipts/stats。
- **修改** `lib/read-runtime/session-history.mjs`
  - 优先通过 `session-index-db.mjs` 查询与分页；
  - `page()` 新增 `includeCompacted` 参数（默认 `true` 用于新聊天页，保留 `false` 兼容旧单测），按完整活跃链（止于 `sideBoundaryDepth`）倒序切分 `HISTORY_PAGE_TURNS = 40` / `HISTORY_PAGE_BYTES = 256 * 1024` / `MAX_PAGE_LINES = 180`；
  - `page()` 同步返回：
    - `timeline`: 当前活跃分支上所有可见 `user` 节点的 `[{ entryId, preview, timestamp }]`（直接从 SQLite `session_entries` 沿活跃链或按深度过滤查询，不读原文件）；
    - `hasOlder` / `before` 与 `hasNewer` / `after`（支持 `around=<entryId>` 定位到中间页后双向翻页！）；
    - `contextUsageSeed`（最近 `compaction` 与最近有效 `assistant.usage` 信息，供首包计算上下文进度条）。
  - 仅按目标页的 `(byte_offset, byte_length)` 列表对已打开的 `fd` 执行 `pread` + `JSON.parse`，单页仅解析几十行。
- **修改** `lib/read-worker.ts` & `lib/read-runtime/worker.mjs`
  - 将原先单一 `__pioraReadWorker` 拆分为**双通道**：
    - `interactive` 通道：真实点击切页（`sessionPage`）、按需展开点查（`sessionEntry` / `sessionPayload` / `sessionMedia`）、`sessionReceipts`；
    - `background` 通道：悬停预取（`prefetchPage`）、目录扫描（`catalogList`）、`sessionStats`、`sessionTranscript`；
    - `file` 通道保持独立（`__pioraFileReadWorker`）。
  - 两个通道共享同一份 WAL 模式 SQLite 文件（`busy_timeout=3000`），低优任务永不阻塞真实点击。
- **修改** `lib/session-catalog-index.ts`、`lib/session-reader.ts`、`lib/worktree.ts`、`lib/rooms/storage.ts`、`app/api/sessions/route.ts`
  - `SessionCatalogIndex`：
    - `firstMessage` 严格截断 `<= 240` 字符再入缓存与 SQLite；
    - 增量校验改为与 SQLite 统一的头尾 4 KB 锚点校验（不再全文件重哈希）；
    - 列表扫描迁移到低优 Worker，冷启优先直接读取 SQLite `sessions` 表并按 `stat` 增量同步变更文件（unchanged 文件 0 解析）。
  - `lib/worktree.ts`：
    - 新增纯文件系统快速解析 `resolveProjectFast(cwd)`：通过向上查找 `.git` 目录或 `.git` 文件（worktree 的 `gitdir: ...` + `commondir` + `HEAD`）解析 `{ projectRoot, branch, isWorktree, isTopLevel }`，仅在特殊 git 配置/异常时回退 `execFile("git")`，并加有界并发池（上限 4），消除 Windows 上几十个并发 `git.exe` 进程风暴；延长缓存 TTL 并保持 worktree 变更时主动失效。
  - `lib/rooms/storage.ts` & `app/api/sessions/route.ts`：
    - 移除 `parseRoom()` 读路径上的 `mkdirSync(room.workspace.path, { recursive: true })`（迁至创建/写入路径）；
    - 缓存 `managedRoomSessionIds`（仅在 room 目录 mtime 变化或 room 写操作时刷新），消除每页 `/api/sessions` 的同步 `readdirSync + readFileSync`。

#### 1.2 验收标准
- 新增 `lib/session-index-db.test.mjs`：覆盖冷建、未变 0 读、$O(1)$ 追加（验证不重读旧前缀）、重写/截断自愈、半行写入不推进 offset、删除重建、损坏库自动恢复、compaction/side-boundary/deleted-user/model_change 语义与旧实现 100% 等价。
- `node --test lib/session-index-db.test.mjs lib/session-read-repository.test.mjs lib/session-catalog-index.test.mjs lib/session-reader.test.mjs` 全部通过。

---

### Milestone 2：有界尾部首包 + 运行中会话切片 + 大载荷按需懒加载

**目标**：让所有会话（空闲、运行中、跨分支、含大图/大工具输出）的首包体积稳定在 `<= 264 KiB`，同时完整保留历史查看、时间线跳转、重试、编辑、分叉语义。

#### 2.1 接口与协议变更
1. **`GET /api/sessions/[id]?view=chat`（升级为默认聊天视图）**：
   - 查询参数：
     - `deferThinking=1&deferMedia=1&deferPayloads=1&includeCompacted=1`
     - `older=<cursor>`（向上翻更早页）
     - `newer=<cursor>`（从 `around` 中间页向下翻更新页）
     - `around=<entryId>`（搜索跳转 / 时间线跳转 / 深链定位）
     - `leafId=<entryId>`（切换历史分支）
   - 响应结构扩展：
     ```ts
     {
       sessionId: string;
       filePath: string;
       leafId: string | null;
       tree: [];
       info: SessionInfo | null;
       context: SessionContext; // 仅包含当前页消息（<= 40 turns / ~256 KiB）
       timeline: Array<{ entryId: string; preview: string; timestamp?: number }>;
       historyPage: {
         older: string | null;
         newer: string | null;
         contextVersion: string;
         totalVisibleCount: number;
         isTail: boolean; // 是否已包含最新尾部
       };
       contextUsageSeed?: {
         tokens: number;
         source: "usage" | "estimate";
       } | null;
       systemPromptBinding?: SessionSystemPromptBinding | null;
       workflowSnapshot?: WorkflowSnapshot | null;
       workflowStateStatus?: WorkflowStateStatus;
     }
     ```
   - **运行中会话一致分页**：当 `live?.isAlive() && live.isRunning()` 时，新增 `buildLiveSessionPage(manager, path, modified, options)`（放进 `lib/session-index/live-page.ts`），对 `manager.getEntries()` 从尾部做同样的有界分页 + `timeline` + 大载荷裁剪，不再调用全量 `buildSessionTranscript`。
2. **大载荷延迟加载（`deferPayloads=1` & `deferMedia=1`）**：
   - 在 `lib/session-index/payload-projection.ts` 中实现纯函数投影：
     - **`toolResult` 文本 > 4 KiB**：保留前 1.5 KiB + 后 1.5 KiB 预览、完整 `details` 里的轻摘要字段（如退出码、diff 行数统计、文件路径等，确保折叠卡片标题与统计徽章与全量完全一致），标记 `deferredPayload: true, deferredByteLength, deferredEntryId`；
     - **`toolCall.input` 序列化 > 4 KiB**（典型如 `write` 写入大文件、`edit` 大段替换）：保留关键摘要字段（`path`, `file_path`, `command` 前 500 字等），大字段替换为裁剪预览并标记 `deferredInput: true, deferredByteLength`；
     - **用户消息内联 base64 图片**：不再内联 MB 级 base64，替换为轻量 URL：`{ type: "image", source: { type: "url", url: "/api/sessions/<id>/entries/<entryId>/media?block=<index>&v=<rev>" }, deferredImage: true, mimeType, bytes }`。
   - **新增按需点查路由**（全部走高优 Worker + SQLite 偏移 `pread`，严禁 `SessionManager.open`）：
     - `GET /api/sessions/[id]/entries/[entryId]/payload`：支持 `kind=toolResult|toolCall&toolCallId=...`，返回完整未裁剪文本/参数/diff；
     - `GET /api/sessions/[id]/entries/[entryId]/media?block=<index>`：返回原始图片二进制流（复用 `history/media` 的 MIME 白名单与 `X-Content-Type-Options: nosniff` 安全头）。
3. **分支切换 `/api/sessions/[id]/context` 迁移至 Worker/SQLite**：
   - 将 `app/api/sessions/[id]/context/route.ts` 从主线程同步 `SessionManager.open(filePath)` 改为复用 `readSessionPage`（支持 `leafId` + `includeCompacted=1` + 完整 ETag/分页）。
   - 同时保留 `view=transcript` 仅供显式全量导出/兼容调用，日常聊天切换不再调用。

#### 2.2 验收标准
- 新增/更新测试覆盖：`around` 中间页加载 + `newer`/`older` 双向衔接不重复不漏条、运行中会话尾部切片、`deferPayloads` 折叠摘要保真、`/payload` 与 `/media` 偏移点查、用户带图消息重试仍能恢复原图。

---

### Milestone 3：消除切页请求风暴与 HTTP/1.1 连接池拥堵

**目标**：将切一次空闲会话的网络并发从 7～10+ HTTP + 1 空闲 SSE 压减至 **1～2 HTTP + 0 空闲 SSE**，同时解除 `sessionHydrating` 过度锁死。

#### 3.1 后端聚合
- **扩展 `GET /api/sessions/[id]/state?view=chat&include=bundle`**（在 `app/api/sessions/[id]/state/route.ts` 中通过新增子模块 `lib/session-index/session-state-bundle.ts` 实现）：
  - 单次请求并行汇总并返回：
    - `running` + `state`（若运行中）
    - `workflowSnapshot` / `workflowStateStatus`（已有）
    - `toolPermission`（复用 `/permissions` 读取逻辑）
    - `toolReviews`（复用 `/tool-reviews` 读取逻辑）
    - `commandSnapshot`（当前活跃/未终结命令及最新 `taskTiming`，供判断是否需要连 SSE）
    - `taskTimings`（仅针对查询参数 `timingPromptId` 传入的当前页最多 40～80 条 ID）
  - 保留原有独立路由 `/permissions`、`/tool-reviews`、`/workflow`、`/submissions` 供单独刷新/变更使用，向后完全兼容。

#### 3.2 客户端连接与轮询治理
- **修改 `hooks/useChatCommandOperations.ts`**：
  - 接受来自状态 bundle 的初始 `commandSnapshot` 与当前页 `taskTimings`；
  - **空闲历史会话不建立 `EventSource(/api/agent/[id]/events?scope=commands)`**：仅在满足以下任一条件时建立连接：
    1. 会话正在运行（`running` / `usingSharedStream`）；
    2. 存在未终结的本地或服务端命令记录；
    3. 用户刚提交新命令/排队操作；
    - 命令全部进入终态且会话空闲后，延迟（如 10s）关闭独立 commands SSE，释放 HTTP/1.1 连接槽位。
  - 仅对**当前已加载页**可见的 user `clientPromptId` 补查缺失 `timings`，消灭几百条历史循环分批请求。
- **修改 `hooks/useAgentSession.ts` 与 `hooks/useWorkflow.ts`**：
  - 切会话挂载时，原本的 `state` + `workflow` + `permissions` + `tool-reviews` + 首批 `timings` 统一消费 `state?view=chat&include=bundle` 的结果，不再在 `sessionHydrating` 变 `false` 时瞬间并发再发 4～5 个重复请求。

#### 3.3 验收标准
- 浏览器/集成测试断言：切换至一个 200 轮的空闲历史会话时，网络层不发起 `/events?scope=commands` SSE，且状态/权限/审核/工作流/timings 合并在 bundle 请求中完成。

---

### Milestone 4：前端分页无缝体验 + 渲染热区瘦身

**目标**：在不破坏现有交互（虚拟滚动、底部跟随、时间线跳转、搜索高亮、分叉、删除、重试）的前提下，接入分页加载并修复前端主线程热区。

#### 4.1 抽离独立子模块（避免膨胀大文件）
- **新增 `hooks/session/usePagedChatHistory.ts`**：
  - 封装分页窗口状态：`messages`, `entryIds`, `timeline`, `historyPage`（`older`, `newer`, `isTail`, `contextVersion`）、`loadingOlder`, `loadingNewer`；
  - **向上滚动自动补页**：监听 `scrollContainerRef` 顶部阈值（如 `scrollTop < 600`），自动拉取 `older`，去重拼接到头部，并与 `VirtualList` 锚点配合保证**视口阅读位置零跳动**；
  - **时间线 / 搜索跳转（`jumpToEntry(entryId)`）**：
    - 若 `entryId` 已在当前已加载 `entryIds` 中，直接调用 `historyRef.current?.revealEntry(entryId)`；
    - 否则请求 `?view=chat&around=<entryId>&includeCompacted=1` 加载目标窗口，高亮定位，并允许用户向上拉 `older`、向下拉 `newer` 或点击“跳回最新”一键回到 `isTail=true` 尾部页；
  - **409 冲突处理**：翻页遇到 `409 History changed` 时静默刷新最新尾页或保持锚点重载。
- **新增 `lib/session-payload-client.ts`**：
  - 封装 `/entries/[entryId]/payload` 的按需加载、并发去重（in-flight dedup）与有界 LRU 缓存（如 8 MB），供 `ToolCallBlock` / `CommandExecutionCard` / `FileChangeBlock` 展开时使用。

#### 4.2 核心改动点
- **`lib/chat-history-client.ts`**：
  - `chatHistoryUrl()` 切回 `view=chat&deferThinking=1&deferMedia=1&deferPayloads=1&includeCompacted=1`（支持 `older` / `newer` / `around` / `leafId`）；
  - `readChatHistorySnapshot()` 移除 `new Blob([body]).size` 双倍拷贝，优先读取 `Content-Length` 响应头，否则按 `body.length` 估算。
- **`lib/session-prefetch.ts`**：
  - 提升 `MAX_RECENT_SESSION_COUNT` 至 `40`、`MAX_RECENT_SESSION_BYTES` 至 `24 MiB`（单首包 `< 256 KiB` 时可轻松缓存 40 个最近会话）；
  - 悬停预取传递 `priority=prefetch`（服务端路由至低优 Worker），且只拉首包；
  - 命中 `recentSessions` 时立即渲染首帧，仅在 `modified` 变更或超过短静默窗口时后台用 `If-None-Match` 静默校验（304 零重渲染）。
- **`components/ChatMinimap.tsx`**：
  - 优先消费后端返回的轻量 `timeline`（若缺失则回退现有 `messages` 遍历，兼容新建/本地临时会话）；
  - 点击节点回调传递 `entryId` 给 `jumpToEntry(entryId)`，实现 30,000 条会话秒跳任意历史提问。
- **前端 3 处零风险热区优化**：
  1. `components/message-view/ToolCallBlock.tsx`：`safeJson({ ... })` 改为仅在 `diagnosticsOpen === true` 时经 `useMemo` 惰性计算；展开时若 `result?.deferredPayload` 或 `block.deferredInput`，触发 `loadDeferredPayload()` 展示加载态并替换为完整内容。
  2. `components/ChatHistory.tsx` & `lib/chat-history-projection.ts`：将 `expanded`（折叠开关状态）从 `prepareChatHistory` 的全量扫描中拆离，把“消息结构分组”与“按 `expanded` 过滤/插入展开行”分成两层 `useMemo`，切换折叠块不再重扫全量消息。
  3. `components/message-view/UserMessageView.tsx`：无缝兼容 URL 形态延迟图片展示；点击重试/编辑时若存在 `deferredImage`，按需回拉对应 `/media` 保持原图不丢。

#### 4.3 验收标准
- 更新 `lib/session-switch-performance.test.mjs`、`hooks/useAgentSession.test.mjs`、`components/CompactProcess.browser.test.mjs`（如涉及）；
- 验证：切会话首帧秒出、上滑加载不跳动、时间线跳到 10,000 条前的消息可正常定位并可跳回最新、展开大 `toolResult`/`write` 可完整查看与打开 diff、带图用户消息展示和重试正常。

---

### Milestone 5：基准压测、回归校验与交付收尾

1. **扩展 `scripts/benchmark-local-read-models.mjs`**：
   - 增加并输出对比指标：
     - 30,000 条 / ~50 MB 会话：SQLite 首次建索引 + 尾页、SQLite 温读尾页 P50/P95、追加 1 条消息增量更新耗时、304 校验 P50/P95；
     - 2,500 个会话目录：SQLite 冷重启直出耗时、增量变更 10 个文件耗时；
     - 并发测试：低优预取大文件期间，高优点击尾页的 P95 延迟（验证无队头阻塞）。
2. **执行验证命令**（严格不跑 `next build`）：
   - `npm run typecheck`
   - `npm run lint`
   - `npm run perf:check`
   - `npm run perf:read-models`
   - 定向单测：`node --test lib/session-index-db.test.mjs lib/session-read-repository.test.mjs lib/session-switch-performance.test.mjs lib/session-catalog-index.test.mjs lib/session-reader.test.mjs hooks/useAgentSession.test.mjs lib/api-route-boundaries.test.mjs`
3. **打包追踪与发布说明检查**：
   - 核对 `next.config.ts` 的 `outputFileTracingIncludes` 与 `scripts/archive-web-runtime.mjs` 是否已包含全部新增 `lib/read-runtime/*.mjs` 文件；
   - 新增 `changelog.d/<唯一标识>.change.md`（使用清晰中文说明会话切换与大会话加载性能优化内容）并运行 `npm run changelog:check`。

---

## 5. 风险控制与明确的非目标

- **非目标（本阶段不做，防止范围蔓延）**：
  - 不修改 `.jsonl` 存储格式，不做 Blob 外置迁移（留作后续独立议题）；
  - 不强行重构 `<ChatWindow key={sessionKey}>` 的整树复用（风险高、状态重置边界复杂；在首包 `< 256 KiB` + 切页请求收敛后先实测，若仍有 mount 抖动再单独立项）；
  - 不在本次引入全文搜索 `FTS5` 改造（`session_entries` 已预留表结构，后续可平滑扩展）。
- **必须守住的正确性红线**：
  1. 不得丢失 compaction 之前的可浏览历史；
  2. 不得破坏 Fork、In-session Branch、Deleted User Message 边界、Side Chat 边界（`SIDE_BOUNDARY_CUSTOM_TYPE`）、Prompt Receipt 确认与恢复；
  3. 任何 SQLite 异常必须能无感降级或自动重建，不得出现类似 Codex 的“投影卡死导致历史空白”；
  4. 修改行为时同步维护相关测试与断言，禁止删除或弱化既有断言。
