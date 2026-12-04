# Piora Agent Team v2：自适应编排增强设计

- 状态：Implementation Ready
- 基线：`main` 上的 TeamRun v1 实现（`lib/team-*.ts`、`extensions/piora-room.ts`、`components/RoomWorkspace.tsx`）
- 前置文档：[AGENT_TEAM_RUNTIME_DESIGN.md](./AGENT_TEAM_RUNTIME_DESIGN.md)（下称“v1 设计”）。v1 的身份、不变量、事件溯源、Outbox、租约、证据门禁**全部继续有效**，本文只描述增量。
- 主要读者：直接实现本功能的编码智能体（Codex 等）和维护者。
- 本文中的“必须”“禁止”“应当”是实现约束。

---

## 0. 给实现者的阅读顺序

1. 先读第 1、2 节，理解“已经有什么、还缺什么”。**不要重写 v1 已经实现的部分。**
2. 按第 13 节的 PR 顺序逐个实现，每个 PR 自带测试，独立可合入。
3. 每个特性小节（第 4–11 节）都有固定结构：动机 → 数据模型 → 事件与 reducer → 协调器行为 → 工具/提示词 → UI → 测试用例。
4. 动手前必须遵守第 15 节“禁止的捷径”和仓库根目录 `AGENTS.md`。

---

## 1. 产品目标

用户在群里直接说一件想做的事，团队就能像一个靠谱的小组一样把它做完：

| 用户期待 | 对应能力 |
| --- | --- |
| 发出需求后立刻有人接单 | 即时接单回执（§10） |
| 有人负责拆解，并按分工派给不同的人 | v1 已有：规划 + 能力匹配；v2 补齐规划者对团队成员的感知（§4） |
| 前一个人做完，后一个人能无缝接上 | 结构化交接单 + 上下文注入（§5） |
| 返工时原来的人接着改，屡次失败时换人 | 返工亲和与故障转移（§6） |
| 遇到问题先在团队内部消化，实在不行才问我 | 协调者分诊与动态重规划（§7） |
| 大任务开工前让我看一眼计划 | 可选计划确认（§8） |
| 多人改代码最后能合到一起 | 集成阶段（§9） |
| 不会无限烧钱、无限跑 | 运行预算（§11） |
| 随时看到谁在干什么、卡在哪里 | 看板与里程碑消息（§12） |

非目标（本版本不做）：

- 跨群（跨 Room）协作；
- 一个群同时运行多个 TeamRun（保持 `oneActiveRunPerRoom`）；
- 让成员在群里自由抢单；派单仍由代码确定性决定；
- 引入 LangGraph、CrewAI 等第二套运行时（v1 设计 §2.2 的禁令继续有效）。

---

## 2. 现状盘点

### 2.1 v1 已实现，必须复用的能力

| 能力 | 代码位置 |
| --- | --- |
| 事件溯源的 TeamRun 状态机、reducer、快照、Outbox | `lib/team-run-reducer.ts`、`lib/team-run-store.ts`、`lib/team-types.ts` |
| 协调器 reconcile 循环：规划 → 标记就绪 → 派单 → 审查 → 汇总 | `lib/team-coordinator-service.ts`（`reconcileUnlocked`） |
| 会话命令事件驱动的自动接续（`command_completed` / `prompt_error` 等触发 reconcile） | `TeamCoordinatorService.onSessionCommandEvent` |
| 结构化计划提交（DAG、验收标准、能力标签、审查策略） | `lib/team-tool-service.ts` `submitTeamPlan`，校验在 `validateTeamPlan` |
| 能力打分派单与工作区互斥 | `capabilityScore` / `chooseTaskMember` / `hasWorkspaceConflict` |
| 审查回路（`changes_requested` → requeue）、最少批准数、禁止自审 | `advanceTaskReviews`、`assertTaskCompletionGate` |
| 证据门禁（改代码的任务必须有运行时验证证据） | `taskNeedsRuntimeVerification` / `taskHasRuntimeVerification` |
| 每次派单的执行上下文、租约令牌哈希、提示词上下文注入 | `lib/team-prompt-context.ts`、`extensions/piora-room.ts` `dynamicTeamContext` |
| 阻塞 → 向用户提问 → 用户回答后恢复 | `resolveStalledOrFinishedRun`、`resumeRun`、`lib/room-submissions.ts` |
| 运行中用户追加指导 | `run.guidance_added` |
| 群消息里程碑（计划、派单、提交、审查、完成） | `publishVisibleMilestones` |
| 任务面板（时间线、证据、产物、重试/停止） | `components/RoomWorkspace.tsx` `renderTasks` |

### 2.2 缺口（本文要解决的问题）

| 编号 | 缺口 | 证据 |
| --- | --- | --- |
| G1 | **规划者看不到团队成员**，无法写出与成员能力标签一致的 `requiredCapabilities`，也无法合理设置 `preferredMemberId` | `dynamicTeamContext` 只注入自身身份；成员名册只在 `lib/room-chat.ts` 的闲聊路由里注入 |
| G2 | **交接信息太薄**：下游只能拿到上游的 `submission.summary` 一行，拿不到产物路径、分支/commit、关键决定和遗留问题 | `piora-room.ts` 第 139 行附近 `Completed dependencies` |
| G3 | **重试时没有历史**：重新派单的执行者看不到上次失败原因、上次进度（审查意见除外） | `TeamTask` 没有尝试历史；`task.requeued` 会清空 `submission` |
| G4 | **返工可能换人**：`task.requeued` 清空 `assignedMemberId`，`chooseTaskMember` 不偏好原执行者；同一成员反复失败也不会主动换人 | `team-run-reducer.ts` `task.requeued`、`chooseTaskMember` |
| G5 | **没有动态重规划**：`replan` purpose 在类型里存在，但从未被派发；`plan.submitted` 在已有任务时直接拒绝；`dispatchPrompt("replan")` 引用了不存在的 `piora_room replan` 动作。任务耗尽重试或审查超限时整个 Run 直接 `failed` | `team-coordinator-service.ts` 第 124、549、612 行；reducer `plan.submitted` |
| G6 | **阻塞直接打扰用户**：任何 `blocked` 都直接进入 `waiting_user`，协调者没有机会先在团队内部解决 | `resolveStalledOrFinishedRun` |
| G7 | **无法在开工前确认计划**：`requirePlanApproval` 写死为 `false`，规划提示词明确要求“不存在用户审批步骤” | `team-types.ts`、`piora-room.ts` 第 147 行 |
| G8 | **没有集成阶段**：执行者在各自 worktree 产出 commit，但没有任何流程把它们合到目标工作区；`integrating` phase 从未进入 | v1 设计 §14.2 已规定流程但未实现 |
| G9 | **没有面向用户的预算**：只有 `maxRunSteps` 调度熔断（触发后抛 `TEAM_CAPACITY_EXCEEDED`），没有时长/派单次数预算，也没有“继续/停止”的选择 | reducer 第 671 行 |
| G10 | **接单反馈慢**：从用户发消息到看到“计划已开始”之间没有任何可见回执 | `publishVisibleMilestones` 只在有 plan 后发消息 |
| G11 | **看板信息不足**：任务列表只有标题/负责人/状态，看不到依赖、尝试次数、交接内容、审查意见，没有整体进度 | `RoomWorkspace.tsx` 第 256–264 行 |
| B1 | 缺陷：`resolveStalledOrFinishedRun` 把 `cancelled` 视为已完成并请求汇总，但 reducer 的 `run.synthesis_requested` 只接受 `completed`/`skipped`，会抛错卡住 | 两处判断不一致 |

---

## 3. 设计原则（v2 新增）

1. **代码决定流程，智能体只做判断。** 重规划、计划确认、集成插入的触发条件都由代码判定；智能体只能通过结构化工具提交决定，提交内容必须经过 reducer 校验。
2. **先内部消化，再升级给用户。** 失败、阻塞、审查超限先交给协调者分诊；只有协调者明确选择 `ask_user`，或重规划次数耗尽，才打扰用户。
3. **交接靠结构化数据，不靠聊天记录。** 下游任务的上下文由上游交接单、产物和尝试历史拼成，有字节上限。
4. **向后兼容。** `TeamRun` schema 版本保持 `1`；所有新字段可选；旧事件日志必须仍能完整回放（`replayTeamRunEvents`）。
5. **不往大文件里堆代码。** `team-coordinator-service.ts`（约 770 行）、`team-run-reducer.ts`（约 777 行）已接近 800 行上限。v2 的新逻辑必须放在新目录 `lib/team/` 下，大文件只通过窄接口调用（详见 §14）。

---

## 4. F1：规划者感知团队成员（解决 G1）

### 4.1 行为

`purpose` 为 `planning`、`replan`、`synthesis` 时，隐藏执行上下文必须附带团队名册：

```text
Team roster (use exact memberId and capability tags):
[{"memberId":"m_1","name":"小研","role":"worker","capabilities":["research","docs"],"workspace":"read_only","status":"ready","busy":false}, ...]
```

字段来源：`room.members[].memberId`、`profile.name`、`profile.role`、`profile.capabilities`、`profile.workspacePolicy.mode`、`binding.status`，`busy` 表示该成员当前有活跃 dispatch（复用 `memberLoad > 0` 的判断）。

规划提示词同时追加以下约束：

- `requiredCapabilities` 只能使用名册里已有的标签，除非确实需要团队暂不具备的能力；
- 只有任务明显只适合某个成员时才设置 `preferredMemberId`；
- 能并行的任务不要串成一条链；每个任务的产出必须能被下游直接使用；
- 涉及代码修改且由多人在独立 worktree 完成时，不需要自己写集成任务（系统会自动插入，见 §9），除非有特殊的集成要求。

### 4.2 实现

- 新建 `lib/team/context-builder.ts`，导出 `buildTeamRosterLines(room, state): string[]`。
- 把 `extensions/piora-room.ts` 中 `dynamicTeamContext` 的拼装逻辑整体迁到 `context-builder.ts` 的 `buildDynamicTeamContext(sessionId)`。扩展文件只保留调用，避免继续变大。迁移必须保持现有输出文本不变（用快照测试锁定），再在此基础上追加新段落。
- `validateTeamPlan` 新增校验：`preferredMemberId` 必须是房间成员（现有逻辑如已校验则保持不变）。

### 4.3 测试

文件：`lib/team/context-builder.test.mjs`

| ID | 场景 | 断言 |
| --- | --- | --- |
| F1-1 | `planning` 上下文 | 包含 `Team roster`，每个 ready 成员一行 JSON，字段齐全 |
| F1-2 | `task` 上下文 | **不**包含名册（避免执行者分心） |
| F1-3 | 成员有活跃 dispatch | 对应成员 `busy: true` |
| F1-4 | 迁移回归 | 对一个固定 fixture，迁移后 `task` 上下文中原有段落的文本和顺序与迁移前一致 |

---

## 5. F2：结构化交接单与上下文注入（解决 G2、G3）

### 5.1 数据模型

`lib/team-types.ts`：

```ts
export interface TeamTaskHandoff {
  /** 本任务实际产出了什么（文件、功能、结论）。1–20 条，每条 ≤ 500 字符。 */
  deliverables: string[];
  /** 做出的关键决定和假设，下游必须知道。0–20 条，每条 ≤ 500 字符。 */
  decisions: string[];
  /** 没做完的部分、已知问题、风险。0–20 条，每条 ≤ 500 字符。 */
  openIssues: string[];
  /** 写给下游执行者的建议。≤ 8 KiB。 */
  notesForDownstream: string;
  /** 改动过的路径（仓库相对路径）。0–200 条。 */
  changedPaths: string[];
}

export interface TeamTaskAttemptRecord {
  attempt: number;
  memberId: string;
  outcome: "submitted" | "changes_requested" | "failed" | "blocked" | "interrupted" | "dispatch_failed";
  /** ≤ 2 KiB，超出截断并以 "…" 结尾。 */
  reason: string;
  /** 最近一次 report_progress 的内容，≤ 1 KiB。 */
  lastProgress?: string;
  at: number;
}

export interface TeamTask {
  // ...v1 字段保持不变
  submission?: {
    summary: string;
    evidenceIds: string[];
    artifactIds: string[];
    submittedAt: number;
    handoff?: TeamTaskHandoff;            // 新增，可选
  };
  /** 新增：由 reducer 追加，最多保留最近 20 条。 */
  history?: TeamTaskAttemptRecord[];
  /** 新增：最近一次 heartbeat 的 progress 文本，供写入 history。 */
  lastProgress?: string;
  /** 新增：协调者在重规划时附加的说明（§7），最多 10 条。 */
  coordinatorNotes?: Array<{ planRevision: number; note: string; at: number }>;
}
```

### 5.2 reducer 规则（全部写在 `lib/team/reducer-history.ts`，由 `team-run-reducer.ts` 在对应 handler 末尾调用）

| 事件 | 追加到 `task.history` |
| --- | --- |
| `task.heartbeat`（带 progress） | 不追加，只更新 `task.lastProgress` |
| `task.submitted` | `outcome: "submitted"`，`reason` 取 `summary` |
| `task.changes_requested` | `outcome: "changes_requested"`，`reason` 取事件 `reason` |
| `task.failed` / `task.blocked` / `task.interrupted` | 对应 outcome，`reason` 取事件 `reason` |
| `dispatch.failed`（且 dispatch 的 purpose 为 `task`） | `outcome: "dispatch_failed"` |

每条记录的 `memberId` 取事件发生时的 `task.assignedMemberId`，或 dispatch 的 `memberId`；`lastProgress` 取当时的 `task.lastProgress`。追加后清空 `task.lastProgress`。超过 20 条时丢弃最旧的。

`task.requeued` 仍然清空 `submission`，但 **`history` 保留**。

### 5.3 工具协议

`piora_room` 的 `submit_task` 新增可选参数 `handoff`（TypeBox schema 与 §5.1 一致，带长度上限）。

校验规则（写在 `lib/team/handoff.ts` 的 `validateHandoff(state, taskId, handoff)`，由 `submitTeamTask` 调用）：

- 如果本任务有下游任务（存在其他任务的 `dependsOn` 包含本任务），`handoff` **必填**，且 `deliverables` 至少 1 条、`notesForDownstream` 非空。缺失时抛 `TeamError("TEAM_HANDOFF_REQUIRED", ...)`，消息要明确告诉模型补全哪些字段后重新调用 `submit_task`。
- 没有下游的任务，`handoff` 可选。
- `changedPaths` 中的每条路径必须是相对路径，禁止 `..` 段和绝对路径，否则返回 `TEAM_INVALID_INPUT`。

在 `lib/team-errors.ts` 中新增错误码 `TEAM_HANDOFF_REQUIRED`，并在 `STATUS_BY_CODE` 中映射 HTTP 状态码 `409`（与 `TEAM_EVIDENCE_REQUIRED` 一致）。

在 `lib/team-run-store.ts` 的 `maxSerializedEventBytes` 中，将 `task.submitted` 的单事件序列化上限从默认的 `64 KiB` 提高到 `256 * 1024`，避免较长的 `summary` 叠加 `handoff` 后触发 `TEAM_INPUT_TOO_LARGE`。

### 5.4 上下文注入与 `get_assignment` 视图（`context-builder.ts`、`lib/team-assignment-view.ts`）

`purpose === "task"` 时，把原来的 `Completed dependencies` 段替换为：

```text
Upstream handoffs:
## <依赖任务标题> (by <成员名>, task <id>)
Summary: ...
Deliverables:
- ...
Decisions:
- ...
Open issues:
- ...
Notes for you: ...
Artifacts:
- [commit] a1b2c3d on branch piora/agent-x — <summary>
- [file] docs/api.md (stored: <storedPath>) — <summary>
Changed paths: src/a.ts, src/b.ts (+12 more)
```

`purpose === "task"` 且 `task.attempt > 1` 时追加：

```text
Previous attempts of this task:
- #1 by 小明: failed — <reason>. Last progress: <lastProgress>
- #2 by 小明: changes_requested — <reason>
Coordinator notes:
- (plan r2) <note>
Previous review findings:
- （沿用现有逻辑）
```

字节预算（UTF-8）：

| 段落 | 上限 |
| --- | --- |
| Upstream handoffs 总计 | 16 KiB；按依赖顺序分配，单个依赖超过 6 KiB 时先截断 `notesForDownstream`，再截断 `changedPaths` |
| Previous attempts + Coordinator notes | 6 KiB；从最新往旧保留 |
| Recent room messages | 保持 v1 的 24 KiB |

截断时必须在末尾写明 `(truncated, use piora_room get_assignment for full data)`。同时必须更新 `lib/team-assignment-view.ts` 中的 `teamAssignmentText`（模型读取的是该函数返回的文本，而非 tool details），在每个 task 中补齐 `attempt`、`maxAttempts`、`assignedMemberId`、`kind`、`risk`、`history`、`coordinatorNotes`，并在顶层补齐 `replan`（`count`、`active`、`log`）与 `budget`，同步更新 `lib/team-assignment-view.test.mjs`。

### 5.5 里程碑消息

`publishVisibleMilestones` 中“我已完成并提交”这条消息，在 summary 之后追加最多 5 条 `deliverables`，以及（如果有）最多 3 条 `openIssues`，以 `⚠` 开头。这部分格式化逻辑放到 `lib/team/milestones.ts`（见 §14 的拆分）。

### 5.6 测试

文件：`lib/team/handoff.test.mjs`、`lib/team/reducer-history.test.mjs`、`lib/team/context-builder.test.mjs`

| ID | 场景 | 断言 |
| --- | --- | --- |
| F2-1 | 有下游的任务 `submit_task` 不带 handoff | 抛 `TEAM_HANDOFF_REQUIRED`，Run 状态不变 |
| F2-2 | 无下游的任务不带 handoff | 提交成功 |
| F2-3 | `changedPaths` 含 `../x` 或 `C:\x` | `TEAM_INVALID_INPUT` |
| F2-4 | 失败 → requeue → 再失败 | `history` 有 2 条，`attempt` 分别为 1、2，`submission` 为空 |
| F2-5 | heartbeat(progress="写到一半") 之后 failed | history 记录的 `lastProgress === "写到一半"`，之后 `task.lastProgress` 被清空 |
| F2-6 | history 超过 20 条 | 只保留最新 20 条 |
| F2-7 | 下游任务上下文 | 包含上游 deliverables、commit 产物的 hash 与 branch |
| F2-8 | 上游 handoff 30 KiB | 注入段落 ≤ 16 KiB，并带截断提示 |
| F2-9 | attempt 2 的上下文 | 包含 `Previous attempts`，带上次失败原因 |
| F2-10 | 回放旧日志（不含新字段） | `replayTeamRunEvents` 成功，`history` 为 `undefined` 或 `[]`，不抛错 |

---

## 6. F3：返工亲和与故障转移（解决 G4）

### 6.1 规则

把 `capabilityScore`、`chooseTaskMember`、`hasWorkspaceConflict`、`normalizedWorkspace`、`memberLoad` 原样迁到 `lib/team/assignment.ts`（纯函数，不依赖 store 和 router），再加入以下规则：

1. **返工亲和**：如果 `task.history` 最后一条的 outcome 是 `changes_requested`，且该成员 `ready`、空闲、没有工作区冲突，则对该成员加 **+60** 分。这样保证原执行者带着自己的 worktree 和上下文继续改。
2. **故障转移**：统计 `task.history` 中各成员 `failed`、`interrupted`、`dispatch_failed` 的次数。某成员在本任务上累计 ≥ 2 次时，只要存在其他候选成员，就把该成员的分数设为 `-Infinity`；如果他是唯一候选，则仍可派给他。
3. **协调者指定优先**：重规划的 `retry_task` 操作可以设置 `preferredMemberId`（§7），沿用现有的 +50 分。
4. `assignmentMode === "fixed"` 的语义不变，且优先级高于第 2 条（固定指派不做故障转移）。

### 6.2 测试

文件：`lib/team/assignment.test.mjs`（纯函数，不需要文件系统）

| ID | 场景 | 断言 |
| --- | --- | --- |
| F3-1 | 迁移回归 | 对 v1 的典型输入，迁移前后选出的成员相同 |
| F3-2 | changes_requested 后，原执行者与另一同能力成员都空闲 | 选原执行者 |
| F3-3 | 原执行者正忙 | 选另一成员（不等待） |
| F3-4 | 成员 A 在本任务失败 2 次，B 可用 | 选 B |
| F3-5 | 成员 A 失败 2 次，且 A 是唯一候选 | 选 A |
| F3-6 | fixed 指派给 A，A 失败 2 次 | 仍只能选 A |

---

## 7. F4：协调者分诊与动态重规划（解决 G5、G6）

这是 v2 的核心特性。

### 7.1 触发条件（由代码判定）

```ts
export type ReplanTrigger =
  | { kind: "task_blocked"; taskIds: string[] }
  | { kind: "task_failed"; taskId: string }                                   // 已耗尽重试，或智能体报告了不可重试的失败
  | { kind: "review_limit"; taskId: string }                                  // 审查轮次或执行次数达到上限
  | { kind: "user_guidance"; messageId?: string; guidance?: string }          // 运行中用户追加了指导，或从 replan 的 ask_user 恢复
  | { kind: "integration_failed"; taskId: string };                           // §9 的集成任务失败
```

协调器在以下位置**改为请求重规划**，而不是直接进入 `waiting_user` 或 `failed`：

| 原位置 | 原行为 | 新行为 |
| --- | --- | --- |
| `resolveStalledOrFinishedRun`：有 blocked 任务且没有可推进的任务 | `run.waiting_user` | `requestReplan({ kind: "task_blocked", taskIds })` |
| `resolveStalledOrFinishedRun`：出现终态失败的任务 | `run.failed` | `requestReplan({ kind: "task_failed", taskId })` |
| `advanceTaskReviews`：审查轮次达到 `task.maxReviewRounds ?? TEAM_DEFAULTS.maxReviewRounds` 或执行次数达到 `task.maxAttempts` | 先 requeue 再 `run.failed` | **不要**追加 `task.requeued`（任务留在 `changes_requested`），调用 `requestReplan({ kind: "review_limit", taskId })`；只有两项均未达上限时才自动 `task.requeued` |
| `room-submissions.ts`：运行中追加了 `run.guidance_added` | 只记录并 steer | 之后调用 `service.onUserGuidance(room.id, current.id, message.id)`（在 `serialize` 锁内执行）：仅当 `phase ∈ { "running", "reviewing", "integrating" }` 时调用 `requestReplan({ kind: "user_guidance", messageId: message.id })`；`waiting_user` 阶段保持原样不触发 |

**回退条件**：满足以下任一条件时，回到 v1 的原行为（`waiting_user` 或 `failed`）：

- `state.replan.count >= TEAM_DEFAULTS.maxReplans`（默认 **4**）；
- 本次重规划（按当前 `sequence`，见 §7.2）的 dispatch 连续失败 `maxTaskAttempts` 次（与 `requestPlanning` 的处理一致）；
- 房间设置 `coordination.adaptiveReplan === false`（新增设置，默认 `true`）。

`user_guidance` 触发不计入 `maxReplans`，但同一时刻最多只有一个进行中的重规划。重规划进行中再到达的 guidance 只追加到 `state.replan.pendingTriggers`，本轮结束后合并为一次新的重规划。

### 7.2 数据模型

```ts
export interface TeamReplanState {
  /** 计入上限的重规划次数（不含 user_guidance）。 */
  count: number;
  /** 全部重规划周期的递增序号（含 user_guidance），用于生成唯一 dispatch taskId `__replan__:${sequence}`。 */
  sequence: number;
  /** 当前进行中的重规划。存在时调度器不派发新的 task。 */
  active?: { dispatchId: string; sequence: number; trigger: ReplanTrigger; requestedAt: number };
  /** 本次 waiting_user 是否由 submit_replan(ask_user) 触发；用户回答后需唤醒协调者继续分诊。 */
  resumeWithReplan?: boolean;
  /** 进行中时到达的新触发，最多 10 条。 */
  pendingTriggers: ReplanTrigger[];
  /** 最近 10 次重规划的结论，供 UI、上下文与里程碑消息展示。 */
  log: Array<{
    revision: number;
    trigger: ReplanTrigger;
    decision: ReplanDecision;
    reason: string;
    summaryLines?: string[];
    at: number;
  }>;
}

export type ReplanDecision = "revise" | "continue" | "ask_user" | "fail_run";

export interface TeamRunState {
  // ...
  replan?: TeamReplanState;    // 新增，可选；首次需要时初始化
}

export interface TeamPlan {
  // ...
  revision: number;            // v1 固定为 1；v2 每次 plan.revised 或 plan.changes_requested 后 +1
  requestApproval?: boolean;   // 新增，可选（§8）
}

export const TEAM_DEFAULTS = {
  // ...
  maxReplans: 4,
  maxTaskAttemptsHardCap: 6,
};
```

`TeamTask` 新增可选字段：

```ts
/** 默认 "work"。"integration" 见 §9。 */
kind?: "work" | "integration";
/** 风险等级，用于计划确认判定（§8）。 */
risk?: "low" | "medium" | "high";
/** 覆盖默认最大审查轮次（当 retry_task 带 extraAttempt 解锁审查上限时递增）。 */
maxReviewRounds?: number;
```

**为什么不新增 phase**：重规划期间，已经在跑的任务应当继续跑完。新增 phase 会与 `task.completed` 等 handler 里的 `state.phase = "running"` 冲突。因此只用 `state.replan.active` 作为“暂停新派单”的标志，phase 保持不变。

### 7.3 计划修订操作

```ts
export type TeamPlanRevisionOp =
  | { op: "add_task"; task: PlanTaskDraft }
  | { op: "update_task"; taskId: string; patch: Partial<Pick<PlanTaskDraft,
      "title" | "description" | "acceptanceCriteria" | "requiredCapabilities" | "dependsOn" | "priority" | "preferredMemberId" | "reviewRequired" | "risk">> }
  | { op: "skip_task"; taskId: string; reason: string }
  | { op: "retry_task"; taskId: string; note: string; preferredMemberId?: string; extraAttempt?: boolean }
  | { op: "add_success_criterion"; criterion: { id: string; description: string; required?: boolean } }
  | { op: "drop_success_criterion"; criterionId: string; reason: string };

/** 与 submit_plan 中单个 task 的输入形状一致（SubmitPlanInput["tasks"][number]，含可选 risk）。 */
export type PlanTaskDraft = SubmitPlanInput["tasks"][number];
```

每个操作的合法性（由 reducer 判定，任何一条不满足就整批拒绝，抛 `TEAM_INVALID_PLAN`）：

| op | 允许的目标状态 | 效果 |
| --- | --- | --- |
| `add_task` | — | 生成 `TeamTask`（id 为 `${runId}:${slug}`，slug 不得与已有任务冲突），`status: "pending"`；`dependsOn` 可以引用已有任务 id 或同批新增的 slug |
| `update_task` | `pending`、`ready`、`blocked`、`failed`、`interrupted`、`changes_requested` | 覆盖字段；`blocked`/`failed`/`interrupted`/`changes_requested` 的任务被 update 后变为 `pending`（重新走依赖检查；若仍卡在尝试/审查上限则应配合 `retry_task`） |
| `skip_task` | 任何**非**运行中（`dispatching`/`queued`/`running`/`submitted`/`reviewing`）且非 `completed` 的状态 | `status: "skipped"`。如果有未被 skip 的任务依赖它，必须在同一批操作里通过 `update_task` 修改它们的 `dependsOn`，否则整批拒绝 |
| `retry_task` | `blocked`、`failed`、`interrupted`、`changes_requested` | 追加 `coordinatorNotes`；`status: "ready"`；清空 `assignedMemberId`/`submission`/`lease`；若 `preferredMemberId` 存在则写入 `task.preferredMemberId`；当 `attempt >= maxAttempts` 或 `reviewRound >= (maxReviewRounds ?? TEAM_DEFAULTS.maxReviewRounds)` 时必须设置 `extraAttempt: true`，否则拒绝；`extraAttempt === true` 时将已达上限的 `maxAttempts` 和/或 `maxReviewRounds` 各 +1，但两者均不得超过 `maxTaskAttemptsHardCap` |
| `add_success_criterion` | — | 追加到 `successCriteria`（`status: "pending"`），同步追加到 `plan.successCriteria`，id 不得重复 |
| `drop_success_criterion` | 该条为 `pending` | 从 `successCriteria` 移除，同时从 `plan.successCriteria` 移除 |

整批操作应用后，必须重新执行 DAG 校验：复用 `topologicalTaskOrder` 检查无环、依赖存在、任务总数 ≤ `maxTasks`，并且没有任何未 skip 的任务依赖已 skip 的任务。

### 7.4 事件

在 `TeamRunEvent` 中新增：

```ts
| { type: "replan.requested"; dispatch: TeamDispatchState; trigger: ReplanTrigger; sequence: number }
| { type: "replan.trigger_deferred"; trigger: ReplanTrigger }
| { type: "plan.revised"; revision: number; reason: string; ops: TeamPlanRevisionOp[]; addedTasks: TeamTask[]; summaryLines?: string[] }
| { type: "replan.resolved"; dispatchId: string; decision: ReplanDecision; reason: string; summaryLines?: string[] }
```

在 `lib/team-run-store.ts` 的 `maxSerializedEventBytes` 中，为 `plan.revised` 配置与 `plan.submitted` 相同的 `8 * 1024 * 1024` 字节上限。

reducer 规则（写在 `lib/team/reducer-replan.ts`，导出 handler 对象，合并进 `TEAM_EVENT_HANDLERS`）：

- `replan.requested`：要求 phase ∈ {`running`, `reviewing`, `integrating`}，且 `replan.active` 不存在；`sequence` 必须等于 `(state.replan?.sequence ?? 0) + 1`（若是重试当前未解决的同一周期可允许复用同一 sequence，见 §7.5）；`dispatch.taskId` 必须为 `__replan__:${sequence}`（以 `__` 开头，与 `task.dispatch_accepted` / `task.prompt_started` 的 sentinel 分支兼容，同时保证每个重规划周期拥有独立的 `nextDispatchAttempt` 计数与 outbox 幂等键）；设置 `replan.active`；如果 trigger 不是 `user_guidance`，且这是新周期（`sequence > prevSequence`），则 `replan.count += 1`。计入 `schedulingSteps`。
- `replan.trigger_deferred`：要求 `replan.active` 存在；追加到 `pendingTriggers`（按 kind + taskId/messageId 去重，最多 10 条）。
- `plan.revised`：要求 `replan.active` 存在，**或** actor 为 system 且 ops 仅包含一个 `kind === "integration"` 的 `add_task`（§9）；`revision` 必须等于 `plan.revision + 1`；应用 ops（§7.3）；`addedTasks` 必须与 `add_task` 操作一一对应（与 `plan.submitted` 一样由工具层预先构造好 `TeamTask`，reducer 负责校验）；更新 `plan.revision`、`plan.taskIds`（追加新任务 id）和 `plan.updatedAt`。计入 `schedulingSteps`。
- `replan.resolved`：要求 `replan.active.dispatchId === dispatchId`；把对应 dispatch 标记为 `completed`；写入 `replan.log`（最多保留最近 10 条，含 `summaryLines`）；若 `decision === "ask_user"`，置 `replan.resumeWithReplan = true`；清除 `active`。
- `deriveReadyTaskIds`：当 `state.replan?.active` 存在时返回 `[]`。
- `run.waiting_user`、`run.failed`、`run.interrupted`、`run.cancelled`：顺带清除 `replan.active`，并把 active dispatch 标记为 interrupted/failed（与现有对 `activeDispatches` 的处理一致）。`run.failed` / `run.cancelled` 同时清除 `replan.resumeWithReplan`。
- `run.resumed`：
  - 新增可选字段 `answerMessageId?: string`（`TeamRunEvent` 的 `run.resumed` 联合项扩展）；
  - 要求 `state.phase !== "waiting_user" || (state.waitingKind ?? "question") === "question"`（禁止通过通用 `/resume` 绕过计划确认或预算确认，违者抛 `TEAM_INVALID_TRANSITION`）；
  - 清除 `state.waitingKind = undefined`；清空 `replan.pendingTriggers`；**不**重置 `replan.count`（防止“恢复 → 重规划”无限循环）；
  - 当原 `phase === "waiting_user"` 且 `state.replan?.resumeWithReplan === true` 时：清除 `replan.resumeWithReplan`，**不**盲目自动把任务置为 `ready`（避免忽略用户回答或跳过已耗尽重试的 `failed` 任务），而是向 `replan.pendingTriggers` 压入 `{ kind: "user_guidance", ...(event.answerMessageId ? { messageId: event.answerMessageId } : {}), ...(event.guidance ? { guidance: event.guidance } : {}) }`，让下一轮 reconcile 立刻带着用户回答唤醒协调者做最终修订。
- `dispatch.failed` 对 purpose `replan` 的 dispatch：只标记 dispatch 失败并清除 `replan.active`（保留 `replan.pendingTriggers` 或由协调器记录待重试的 trigger，不影响任何 task）。协调器在下一轮 reconcile 时决定重试或回退。

### 7.5 协调器行为

新建 `lib/team/replan-coordinator.ts`，导出：

```ts
export function detectReplanTrigger(state: TeamRunState): ReplanTrigger | undefined;
export function shouldFallbackToLegacy(state: TeamRunState, room: CollaborationRoomV3): boolean;
export async function requestReplan(deps: CoordinatorDeps, state: TeamRunState, room: CollaborationRoomV3, trigger: ReplanTrigger, options?: { retrySequence?: number }): Promise<TeamRunState | undefined>;
```

`CoordinatorDeps` 是从 `TeamCoordinatorService` 暴露出来的窄接口：`store`、`createDispatch`、`queueDispatch`、`deliverPendingOutbox`、`now`。为了能被注入，需要把这几个方法从 `private` 改为 `/** @internal */` 的公开方法，**禁止**复制一份实现。

`requestReplan` 的流程：

1. 如果 `replan.active` 已存在，追加 `replan.trigger_deferred` 后返回更新后的 state。
2. 如果 `shouldFallbackToLegacy` 为真（且 `trigger.kind !== "user_guidance"`），返回 `undefined`，由调用方执行 v1 的原行为。
3. 选择协调者成员（`state.coordinatorMemberId`；不可用时使用 `plannerMemberId`；都不可用则回退返回 `undefined`）。
4. 确定 `sequence = options?.retrySequence ?? (state.replan?.sequence ?? 0) + 1`，构造 `taskId = \`__replan__:${sequence}\``；计算 `attempt = nextDispatchAttempt(state, "replan", taskId, memberId)`；超过 `maxTaskAttempts` 则回退返回 `undefined`。
5. 追加 `replan.requested`（带 `sequence` 和 `dispatch`），入队 dispatch，提示词为 `dispatchPrompt("replan")`（见 §7.6），然后 `deliverPendingOutbox`。若投递立即失败（如 dispatch 进入 failed），在同一调用链内以 `retrySequence: sequence` 重试直至活跃或触发回退（与 `requestPlanning` 逻辑对称）。

`TeamCoordinatorService` 新增公开方法 `onUserGuidance(roomId, runId, messageId)`：在 `serialize(roomId, runId)` 内读取最新状态，若 `["running", "reviewing", "integrating"].includes(state.phase)` 则调用 `requestReplan(..., { kind: "user_guidance", messageId })` 并返回最新 state。

`TeamCoordinatorService.resumeRun` 增强：当传入 `answerMessageId` 时，在同一批 `appendTeamRunEvents` 中、在 `run.resumed` 之前附加 `run.guidance_added`（若 `state.guidance` 尚未包含该 `messageId`），并在 `run.resumed` 中传入 `answerMessageId`，确保用户回答既持久化在 `state.guidance` 里，又可被 `replan` 上下文读取。

`reconcileUnlocked` 的接入点：

- 在 `advanceTaskReviews` 之后、`dispatchReadyTasks` 之前：如果 `replan.active` 不存在且 `pendingTriggers` 非空，就把它们合并成一个 trigger（优先非 `user_guidance`；多个 `user_guidance` 合并为最后一条）发起重规划。
- 重规划进行中（`Boolean(state.replan?.active)`）时，仍然执行 `advanceTaskReviews` 和 outbox 投递（正在跑的任务和审查照常推进），但必须**同时跳过 `stranded` 检查与 `dispatchReadyTasks`**（否则协调者正在跑 `__replan__` 导致自身负载 > 0 时，可能误判没有空闲成员而错误触发 `run.interrupted`）。
- 在 `resolveStalledOrFinishedRun` 中：如果 `replan.active` 存在，直接返回 `undefined`（等待协调者决定），不能判定为停滞。

### 7.6 工具：`submit_replan`

`piora_room` 新增动作 `submit_replan`，只允许 `purpose === "replan"` 的 dispatch 调用。在 `extensions/piora-room.ts` 中必须在顶部的结构化 TeamRun 分支（`if (!params.roomId)` 检查之前）处理，与其他结构化动作（`submit_plan`、`submit_task` 等）一致。

同时：

- 收紧 `lib/team-tool-service.ts` 中的 `submitTeamPlan`：`if (context.purpose !== "planning")`（不再允许 `replan` 调用 `submit_plan`）；
- 更新 `context-builder.ts` 中的 `nextAction`：`context.purpose === "replan"` 时必须输出 `"submit_replan"`。

参数：

```ts
{
  decision: "revise" | "continue" | "ask_user" | "fail_run";
  content: string;               // 决定理由，≤ 4 KiB，必填
  ops?: TeamPlanRevisionOp[];    // decision=revise 时必填且非空；最多 32 条
  question?: string;             // decision=ask_user 时必填，≤ 4 KiB
}
```

`lib/team-tool-service.ts` 新增 `submitTeamReplan(sessionId, toolCallId, input)`。为控制文件体积，实现放在 `lib/team/replan-tool.ts`，`team-tool-service.ts` 只做转发。处理规则：

| decision | 追加的事件（同一批，原子提交） |
| --- | --- |
| `revise` | `plan.revised`（附带由工具层生成的 `summaryLines`）+ `replan.resolved` |
| `continue` | `replan.resolved`。只有当前 trigger 为 `user_guidance` 时才允许，否则抛 `TEAM_INVALID_INPUT`（失败或阻塞不能“当作没看见”） |
| `ask_user` | `replan.resolved`（reducer 将置 `resumeWithReplan: true`）+ `run.waiting_user`（`reason: question`，`waitingKind: "question"`），并发布 `kind: "question"` 的群消息。correlationId 沿用 `team:${runId}:question:${retryGeneration}` 格式，同时更新 `lib/room-question.ts` 中的 `isCurrentRoomQuestion` 增加 `(run.waitingKind ?? "question") === "question"` 校验，确保现有回答/恢复流程安全复用 |
| `fail_run` | `replan.resolved` + `run.failed` |

提交后调用 `reconcile(..., "plan_submitted")`。

同时修正 `dispatchPrompt("replan")`，改为：

```text
Triage the Team run problem described in the execution context and submit exactly one decision through piora_room submit_replan.
Prefer fixing inside the team (retry with concrete guidance, reassign, split, or skip non-essential work) before asking the user.
Ask the user only for information or decisions no team member can obtain.
```

### 7.7 重规划上下文（`context-builder.ts`）

`purpose === "replan"` 时注入：

- 团队名册（§4）；
- 当前计划摘要：`plan.revision`、全部任务（id、标题、状态、负责人、attempt/maxAttempts、reviewRound/maxReviewRounds、依赖）；
- 触发详情：
  - `task_blocked`/`task_failed`/`review_limit`/`integration_failed`：相关任务的完整描述、验收标准、`history`、最近一次审查意见、最近一次 handoff；
  - `user_guidance`：该条用户消息（通过 `messageId` 读取全文）或 `trigger.guidance` 文本；
- 剩余预算：`maxReplans - count`、每个任务剩余的尝试次数与审查轮次；
- `replan.log` 中最近 3 次的结论（避免重复做同样的决定）；
- 决策契约：

```text
submit_replan contract:
- decision=revise: provide ops. Allowed ops: add_task, update_task, skip_task, retry_task, add_success_criterion, drop_success_criterion.
- retry_task must include a concrete note telling the executor what to do differently; set extraAttempt=true when the task has reached maxAttempts or maxReviewRounds.
- skip_task requires updating dependents' dependsOn in the same ops batch.
- decision=continue is only valid for user_guidance that needs no plan change.
- decision=ask_user: question must be specific and answerable; explain what you already tried.
- decision=fail_run: only when the objective is impossible or unsafe.
```

### 7.8 群消息

`publishVisibleMilestones` 新增两类消息（逻辑放在 `lib/team/milestones.ts`）：

- 重规划开始，correlation `replan:${dispatchId}:requested`，作者为系统：“任务「X」遇到问题，协调者正在调整计划…”（`user_guidance` 触发时不发，避免刷屏）。
- 计划已调整，correlation `plan:${revision}`（沿用现有前缀；`revision === 1` 时保持原“团队计划已开始”，`revision >= 2` 时从 `replan.log` 对应条目的 `reason` 与 `summaryLines` 渲染，保证跨重启幂等），作者为协调者：

```text
计划已调整（第 2 版）：<reason>
+ 新增：编写迁移脚本
~ 重试：修复登录测试（交给 小红，说明：改用 mock 时钟）
− 跳过：性能基准（非必需）
```

### 7.9 测试

文件：`lib/team/reducer-replan.test.mjs`（reducer 纯测试）、`lib/team-coordinator-replan.test.mjs`（协调器集成测试，复用 `team-coordinator-service.test.mjs` 里的 `FakeRouter` 模式：把 FakeRouter 与 `waitFor` 抽到 `lib/team-test-helpers.mjs` 共享；该文件不以 `.test.mjs` 结尾，不会被当作测试执行）。

reducer：

| ID | 场景 | 断言 |
| --- | --- | --- |
| R-1 | `replan.requested` 在 `running` | `replan.active` 已设置，`count === 1`，`sequence === 1` |
| R-2 | active 期间再次 `replan.requested` | 抛 `TEAM_INVALID_TRANSITION` |
| R-3 | active 期间 `deriveReadyTaskIds` | 返回 `[]`，即使存在依赖已满足的 pending 任务 |
| R-4 | `plan.revised` 的 add_task 依赖已完成任务 | 新任务为 `pending`，下一次 `deriveReadyTaskIds` 包含它 |
| R-5 | `plan.revised` 产生环 | 抛 `TEAM_INVALID_PLAN`，state 不变 |
| R-6 | skip_task 但未修改下游的 dependsOn | 抛 `TEAM_INVALID_PLAN` |
| R-7 | skip 一个任务并同时 update 它的下游 | 成功；下游的 dependsOn 不再包含被 skip 的任务 |
| R-8 | update_task 一个 `running` 的任务 | 抛 `TEAM_INVALID_PLAN` |
| R-9 | retry_task：attempt === maxAttempts 或 reviewRound >= maxReviewRounds，不带 extraAttempt | 抛错 |
| R-10 | retry_task 带 extraAttempt，已到 hard cap | 抛错 |
| R-11 | retry_task 成功 | `status: "ready"`，`coordinatorNotes` 有 1 条，`history` 保留；review_limit 时 `maxReviewRounds` 递增 |
| R-12 | revision 不连续（跳号） | 抛错 |
| R-13 | `user_guidance` 触发 | `count` 不增加，`sequence` 递增 |
| R-14 | `run.resumed` | `pendingTriggers` 被清空，`count` 保持，`waitingKind` 被清除；在 `waitingKind !== "question"` 时抛 `TEAM_INVALID_TRANSITION` |
| R-15 | 旧日志回放 | 成功，`replan` 为 undefined |
| R-16 | `dispatch.failed`（purpose replan） | `replan.active` 被清除，任务状态不变 |

协调器：

| ID | 场景 | 断言 |
| --- | --- | --- |
| C-1 | 执行者 block_task | 派出 purpose 为 `replan` 的 dispatch 给协调者；Run **不**进入 `waiting_user` |
| C-2 | 协调者 `submit_replan(revise, retry_task 并附 note)` | 任务重新派出；执行者上下文包含 `Coordinator notes` |
| C-3 | 任务失败耗尽 → 协调者 `submit_replan(ask_user)` → 用户回答 | Run 进入 `waiting_user` 并产生 `question` 消息；用户回答后 `resumeRun` 持久化 `guidance` 并再次唤醒协调者 `replan`（上下文含用户回答），协调者调用 `retry_task(extraAttempt: true)` 后任务恢复执行 |
| C-4 | 任务重试耗尽 / 审查达轮次上限 | 触发 `task_failed` / `review_limit` 重规划（且审查达上限时未先自动 requeue），而不是直接 `run.failed` |
| C-5 | `count` 达到 maxReplans 后再次失败 | 回退为 `run.failed`（v1 行为）；且前 4 次各成功 1 次的重规划不会因为共享 attempt 计数而提前失败 |
| C-6 | `adaptiveReplan=false` | 完全保持 v1 行为（block → waiting_user） |
| C-7 | 重规划期间另一个任务提交，或已有 ready 任务且只有协调者在线 | 审查照常进行，无新任务派出，也不会被 `stranded` 误中断；重规划结束后恢复派单 |
| C-8 | 重规划期间用户追加 2 条指导 | 结束后只再发起 1 次 `user_guidance` 重规划；`waiting_user` 时追加指导不触发重规划 |
| C-9 | 协调者回复结束但没调用 submit_replan | `dispatch.failed`（code `TEAM_STRUCTURED_SUBMISSION_REQUIRED`）→ 同 sequence 重试；连续失败 3 次后回退 |
| C-10 | `continue` 用于 `task_failed` 触发 | 工具返回 `TEAM_INVALID_INPUT`；Run 状态不变 |
| C-11 | 进程重启时有进行中的重规划 | `recoverAll` 之后 dispatch 订阅恢复，协调者提交后流程继续 |

---

## 8. F5：可选计划确认（解决 G7）

### 8.1 设置

`room.coordination`（**需同步更新** `lib/team-types.ts` 中的 `CollaborationRoomV3["coordination"]` 与 `lib/room-types.ts` 中的 `CollaborationRoom["coordination"]`）新增：

```ts
planApproval: "never" | "auto" | "always";
adaptiveReplan: boolean;
```

配置贯通路径：

- 已有房间读取时在 `lib/rooms/storage.ts` `parseRoom` 中补默认值：`planApproval ??= "never"`、`adaptiveReplan ??= true`（保持旧房间和现有低层测试行为不变）；
- `lib/rooms/members.ts` 的 `createRoom` 同样初始化为 `planApproval: "never"`、`adaptiveReplan: true`；
- 新建的托管群聊在 `lib/room-creation.ts` `createManagedRoom` 调用 `configureRoomCoordination` 时传入 `planApproval: "auto"`；
- `lib/rooms/members.ts` 的 `configureRoomCoordination` 与 `app/api/rooms/[id]/route.ts` 的 `action === "configure"` 必须支持接收、校验并保存 `planApproval`、`adaptiveReplan`（及 §11 的 `budget`）；
- 房间设置对话框 `RoomSettingsDialog.tsx` 的“编排”页签增加三选一控件（文案：“开工前确认计划：从不 / 大任务时 / 总是”）、自适应重规划开关和预算输入框。

`"auto"` 的判定（`lib/team/plan-approval.ts` `planNeedsApproval(plan, tasks, room)`），满足任一条件即需要确认：

- 任务数 ≥ 6；
- 任一任务的 `risk === "high"`（规划者在 `submit_plan` 中声明，见下文）；
- 规划者在 `submit_plan` 中设置了 `requestApproval: true`。

`submit_plan` 的 task schema 新增可选字段 `risk?: "low" | "medium" | "high"`；plan 级别新增可选字段 `requestApproval?: boolean`。规划提示词说明：涉及删除数据、修改发布/CI 配置、大范围重构、或需要花费外部资源的任务，标记为 `risk: "high"`。

### 8.2 事件与 reducer

```ts
| { type: "plan.approval_requested"; revision: number }
| { type: "plan.approved"; revision: number }
| { type: "plan.changes_requested"; revision: number; feedbackMessageId: string }
```

`TeamRunState` 新增：

```ts
waitingKind?: "question" | "plan_approval" | "budget";
previousPlan?: {
  revision: number;
  objective: string;
  tasks: Array<{ id: string; title: string; description: string; dependsOn: string[]; risk?: "low" | "medium" | "high" }>;
};
```

- `plan.approval_requested`：要求 phase 为 `planning` 且 plan 已存在且 `plan.revision === revision`；`phase = "waiting_user"`，`waitingKind = "plan_approval"`。
- `plan.approved`：要求 `phase === "waiting_user"`、`waitingKind === "plan_approval"` 且 `plan.revision === revision`；`phase = "running"`，清除 `waitingKind`、`waitingReason` 和 `previousPlan`。它在语义上替代了 `run.started`，计入 `schedulingSteps`。
- `plan.changes_requested`：要求 `phase === "waiting_user"`、`waitingKind === "plan_approval"` 且 `plan.revision === revision`；先将当前 `plan` 与任务摘要保存到 `state.previousPlan`，再清空 `plan`、`tasks`、`successCriteria`（此时还没有任何任务开始执行）；`phase = "planning"`，清除 `waitingKind`、`waitingReason`；把 `feedbackMessageId` 追加到 `guidance`；`retryGeneration += 1`，使规划的尝试计数重新开始。

`run.started` handler 保持不变。为了兼容，`plan.approved` 之后不再追加 `run.started`。

### 8.3 工具与协调器

- `submitTeamPlan`：生成 `revision = (state.previousPlan?.revision ?? 0) + 1`；在 `plan.submitted` 之后，如果 `planNeedsApproval` 为真，追加 `plan.approval_requested`，**否则**追加 `run.started`（现有行为）。
- `plan.submitted` 的 reducer 校验：要求 `event.plan.revision === (state.previousPlan?.revision ?? 0) + 1`（旧日志 `previousPlan` 为 `undefined`，故 `revision === 1` 完全兼容）。
- 提示词：`context-builder.ts` 中原本写死的“计划提交后由系统自动开始执行，不存在用户审批步骤……”改为按房间设置生成：
  - `never`：保留原文；
  - `auto`/`always`：说明“计划可能需要用户确认后才开始执行；不要在回复里催促用户，系统会展示确认卡片”。
- 用户要求修改后的重新规划（`state.previousPlan` 存在），`context-builder.ts` 注入 `state.previousPlan` 的任务列表摘要（已在 `state.guidance` 中的用户反馈会由现有 guidance 段落自动注入全文）。

### 8.4 API

新增 `POST /api/rooms/[id]/runs/[runId]/decision`（`app/api/rooms/[id]/runs/[runId]/decision/route.ts`），请求体（需含 `sessionId`，鉴权方式与同目录 `resume`/`cancel` 路由一致，使用 `requireRoomCoordinatorBySession`）：

```ts
| { sessionId: string; kind: "plan_approval"; revision: number; decision: "approve" }
| { sessionId: string; kind: "plan_approval"; revision: number; decision: "revise"; feedback: string }   // feedback 1–8000 字符
| { sessionId: string; kind: "budget"; decision: "extend" | "stop" }                                      // §11
```

处理逻辑放在 `lib/team/run-decisions.ts`，并在协调器的 `serialize` 锁内执行：

- `approve` → `plan.approved` → `reconcile("user_resumed")`；
- `revise` → 先以本地用户身份（`localRoomUserAuthor()`）追加一条群消息（内容为 feedback，`replyTo` 指向计划确认卡片 `team:${runId}:plan-approval:${revision}`），再追加 `plan.changes_requested`（引用该消息 id）→ `reconcile("plan_submitted")`；
- revision 与当前计划不一致或当前不处于对应 `waitingKind` 时返回 409（`TEAM_REVISION_CONFLICT` / `TEAM_INVALID_TRANSITION`）。

### 8.5 UI 与里程碑消息

- `RoomMessage.kind` 联合类型扩展新增 `"plan_approval"` 和 `"budget_limit"`。
- `lib/team/milestones.ts`：
  - 当 `state.phase === "waiting_user" && state.waitingKind === "plan_approval"` 且 `state.plan` 存在时，发布 `kind: "plan_approval"` 消息（作者为协调者，correlation `team:${runId}:plan-approval:${state.plan.revision}`，内容为计划 Markdown：任务列表、依赖、负责人建议，高风险任务标 ⚠），并且**不**发布 `plan:${revision}`（“团队计划已开始”）；
  - 批准后进入 `running` 时，再照常发布 `plan:${revision}`。
- `RoomWorkspace.tsx` 渲染接线：
  - **必须**更新 `renderMessage` 中 `if (message.author.kind === "system" && !isQuestion)` 的判断，把 `message.kind === "plan_approval"` 与 `message.kind === "budget_limit"` 也纳入交互卡片豁免，避免系统作者的卡片被渲染成纯文本 `.systemMessage`；
  - `components/RoomUi.tsx` 的 `RoomTaskSummary` 与 `RoomWorkspace.tsx` 的 `renderTasks` 在 `phase === "waiting_user"` 时，按 `run.waitingKind` 展示对应文案与跳转按钮（`question` → 回复问题，`plan_approval` → 查看待确认计划，`budget` → 处理预算上限），不再一律显示“回复这个问题”。
- 新组件 `components/room-team/PlanApprovalCard.tsx`：当 run 的 `phase === "waiting_user"`、`waitingKind === "plan_approval"` 且 revision 匹配时，显示三个按钮“开始执行 / 修改计划 / 取消”。“修改计划”展开一个文本框，提交后调用 `revise`；已处理的卡片显示为只读，并标注“已批准”或“已要求修改”。
- i18n：在 `lib/i18n/messages/room-ux.ts` 的 `copy` 对象按现有扁平 camelCase 规范新增中英文 key：`planApprovalTitle`、`planApprovalApprove`、`planApprovalRevise`、`planApprovalRevisePlaceholder`、`planApprovalApproved`、`planApprovalRevised`、`planApprovalReview`、`waitingPlanApproval`、`waitingBudget`、`budgetTitle`、`budgetExtend`、`budgetStop`、`budgetResolved`、`budgetReview`。

### 8.6 测试

| ID | 文件 | 场景 | 断言 |
| --- | --- | --- | --- |
| P-1 | `lib/team/plan-approval.test.mjs` | `planNeedsApproval` 的各种组合 | auto 模式下 6 个任务 / 有 high 风险 / requestApproval 都需要确认；never 永远不需要；always 永远需要 |
| P-2 | `lib/team-coordinator-plan-approval.test.mjs` | auto 模式，提交 7 个任务 | Run 进入 `waiting_user/plan_approval`；**没有**任何 task dispatch；出现 kind 为 `plan_approval` 的群消息，且**未**提前出现“团队计划已开始” |
| P-3 | 同上 | approve | phase 为 `running`，任务开始派发，随后出现“团队计划已开始” |
| P-4 | 同上 | revise | 再次派出 planning dispatch；上下文包含反馈和 `previousPlan`；新计划的 revision 为 2 |
| P-5 | 同上 | 用旧 revision approve，或用 `/resume` 试图绕过计划确认 | 分别返回 409（`TEAM_REVISION_CONFLICT` / `TEAM_INVALID_TRANSITION`） |
| P-6 | 同上 | never 模式 | 行为与 v1 完全相同（回归） |
| P-7 | `lib/team-api-routes.test.mjs`（扩展已有文件） | decision 路由的参数与鉴权校验 | 非协调者返回 403；缺少 feedback 返回 400；未知 kind 返回 400 |
| P-8 | `components/room-team/PlanApprovalCard.browser.test.mjs` | 卡片交互 | 点“开始执行”只发出一次请求；处理中按钮禁用；处理完成后卡片变为只读 |

---

## 9. F6：集成阶段（解决 G8，落实 v1 设计 §14.2）

### 9.1 触发规则（`lib/team/integration.ts` `planIntegration(state, room)`）

当以下条件**全部**满足时，系统自动插入一个集成任务：

1. 所有 `kind !== "integration"` 的任务都处于 `completed` 或 `skipped`；
2. 已完成任务的 submission 中，至少有一个 `commit` 或 `patch` 产物，且其产出成员当前为 `workspacePolicy.mode === "dedicated_worktree"` **或** 产物本身带有 `commit.branch`；
3. 计划中还没有集成任务（没有 `kind === "integration"` 的任务，也没有 `requiredCapabilities` 包含 `"integration"` 的任务）；
4. 涉及这些产物的成员的 `workspacePolicy.integration` 不全是 `"artifact_only"`。如果全部是 `artifact_only`，说明用户只要产物，不需要合并。

目标负责人与审查策略的确定性选择（避免触发 `validatePlanMembersAndTasks` 的“preferredMemberId 不能出现在 reviewerMemberIds 中”约束）：

- `preferredMemberId`：优先选第一个 `ready` 且非 `read_only`、能力含 `"integration"` 的成员；否则若协调者非 `read_only` 则选协调者；否则留空（`undefined`，由能力打分选非只读执行者）；
- `reviewerMemberIds = room.coordination.defaultReviewerMemberIds.filter((id) => id !== preferredMemberId)`；
- `reviewRequired = room.coordination.requireReviewForCodeChanges && reviewerMemberIds.length > 0`。

插入方式：系统身份（actor `{ kind: "system", id: "piora" }`）追加 `plan.revised`，ops 为一个 `add_task`，**不**经过协调者分诊，也**不**计入 `replan.count`。任务内容：

```ts
{
  id: "__integration",            // 最终 id 为 `${runId}:__integration`（首字符为 runId，满足 TASK_ID_PATTERN 且不触发 task.id.startsWith("__")）
  kind: "integration",
  title: "集成各成员的改动",
  description: "<自动生成：列出每个 commit/patch 产物的成员、分支、hash、摘要，以及目标工作区路径>",
  acceptanceCriteria: [
    "所有列出的 commit/patch 已应用到目标工作区，冲突已解决",
    "在目标工作区运行了项目的验证命令并通过",
    "发布最终 commit 产物"
  ],
  requiredCapabilities: ["integration"],
  dependsOn: [/* 所有产出 commit/patch 的任务 id */],
  ...(preferredMemberId ? { preferredMemberId } : {}),
  reviewRequired,
}
```

reducer 的 `plan.revised` 对 system actor 的放行条件：ops 只包含一个 `add_task`，且该任务 `kind === "integration"`。

### 9.2 协调器

- 在 `resolveStalledOrFinishedRun` 中，请求汇总之前先调用 `planIntegration`；需要插入时，追加事件后返回新的 state（下一轮 reconcile 会派发这个集成任务）。
- 集成任务派发时 phase 设为 `integrating`：`task.dispatch_requested` 的 handler 中，如果 `task.kind === "integration"`，则设置 `state.phase = "integrating"`。集成任务完成后，现有 `task.completed` handler 会把 phase 设回 `running`。
- 集成任务失败（耗尽重试）→ `requestReplan({ kind: "integration_failed", taskId })`。
- 修正 B1：`resolveStalledOrFinishedRun` 判断“全部完成”时只认 `completed` 和 `skipped`；如果存在 `cancelled` 的任务，又没有其他可推进的任务，则视为停滞，走重规划（协调者可以 skip 掉它）。

### 9.3 上下文

集成任务的上下文（`context-builder.ts`）额外包含：

- 所有上游 commit/patch 产物：成员、分支、hash、`storedPath`、各自的 handoff `changedPaths`；
- 目标工作区：执行者（通常为协调者）的 `binding.cwd`，没有时使用 `room.workspace.path`；
- 操作建议：逐个 cherry-pick 或 apply patch；遇到冲突时阅读双方的 handoff 理解意图再解决；全部应用后运行验证；最后用 `publish_artifact(kind="commit")` 发布结果。

服务器**禁止**自己执行 merge 或 cherry-pick（v1 设计 §14.2）。

### 9.4 测试

文件：`lib/team/integration.test.mjs`（纯函数）、`lib/team-coordinator-integration.test.mjs`

| ID | 场景 | 断言 |
| --- | --- | --- |
| I-1 | 两个 worktree 执行者各自产出 commit，全部完成 | 自动插入 `${runId}:__integration` 任务，依赖两者，派给协调者；phase 为 `integrating` |
| I-2 | 只有 report 产物 | 不插入，直接汇总 |
| I-3 | 规划者自己写了 integration 能力的任务 | 不重复插入 |
| I-4 | 所有成员都是 `artifact_only` | 不插入 |
| I-5 | 集成任务没有运行时验证证据就提交 | 被现有门禁拒绝（`TEAM_EVIDENCE_REQUIRED`） |
| I-6 | 集成任务失败耗尽 | 触发 `integration_failed` 重规划 |
| I-7 | 插入集成任务 | `replan.count` 不变；当协调者同时在 `defaultReviewerMemberIds` 中时自动排除自审，不抛 `TEAM_INVALID_PLAN` |
| I-8（B1） | 一个任务 cancelled，其余全部 completed | 不请求汇总；触发重规划 |

---

## 10. F7：即时接单回执（解决 G10）

- `CreateTeamRunInput`（`lib/team-run-store.ts`）、`run.created` 事件（`lib/team-types.ts`）与 `TeamRunState` 新增可选字段 `sourceMessageId?: string`。
  - `lib/room-submissions.ts` 的显式建单、普通消息自动建单和 `startRoomIntakeTask` 都必须传入 `sourceMessageId`；
  - 直接通过 `POST /api/rooms/[id]/runs` 创建的 Run 可不传 `sourceMessageId`，回执不带 `replyTo`。
- 空闲团队收到未指定成员的普通独立消息时，由协调者模型用一次有时限、无工具的判断确认是否为明确工作请求。确认后用原始目标及附件建单，把项目调查交给 Run。闲聊、不明确的需求和分类失败沿用普通接待。
- `createRun` 成功后（即 `run.created` 之后的第一次 reconcile），`publishVisibleMilestones` 发布一条消息：correlation `team:${runId}:accepted`，作者为协调者，`replyTo: state.sourceMessageId`，内容为“收到，由我来负责。我先拆解任务，马上同步计划。”。
- 如果房间开启了计划确认，不需要额外提示；确认卡片会单独出现。

测试（加到 `lib/team-coordinator-service.test.mjs`）：

| ID | 断言 |
| --- | --- |
| A-1 | createRun 后、planning dispatch 完成前，存在 correlation 为 `team:${runId}:accepted` 的消息，且 `replyTo` 等于 `sourceMessageId` |
| A-2 | 重复 reconcile 不会产生第二条（correlation 幂等） |

---

## 11. F8：运行预算（解决 G9）

### 11.1 设置与状态

`room.coordination`（`CollaborationRoomV3` 与 `CollaborationRoom`，缺省值在 `createRoom` / `parseRoom` 中补齐，经 `configureRoomCoordination` 保存）新增：

```ts
budget: {
  maxWallClockMs: number;     // 默认 4 * 60 * 60_000（4 小时）；0 表示不限制
  maxDispatches: number;      // 默认 80；统计所有 purpose 的 dispatch；0 表示不限制
}
```

`CreateTeamRunInput` 与 `run.created` 事件新增可选字段 `budgetLimits?: { maxWallClockMs: number; maxDispatches: number }`。`TeamCoordinatorService.createRun` 在创建时将 `room.coordination.budget` 作为 `budgetLimits` 传入；`run.created` reducer 将其快照为：

```ts
budget?: { dispatchCount: number; extensions: number; limits: { maxWallClockMs: number; maxDispatches: number } };
```

旧事件日志中 `run.created` 不含 `budgetLimits` 时，`state.budget` 为 `undefined`，预算检查视为不限制，保持完全兼容。后续修改房间设置不影响已在运行的 Run。

`dispatchCount` 由 reducer 在 `planning.requested`、`task.dispatch_requested`、`task.review_requested`（按 `event.dispatches.length` 计）、`replan.requested`、`run.synthesis_requested` 中递增（当 `state.budget` 存在时）。

### 11.2 行为

- `run.waiting_user` 事件新增可选字段 `waitingKind?: "question" | "budget"`（默认 `"question"`）。
- 在 `reconcileUnlocked` 中，先计算 `const budgetExceeded = isBudgetExceeded(state, this.now())`（`limits.maxWallClockMs > 0 && now - state.createdAt > limits.maxWallClockMs` 或 `limits.maxDispatches > 0 && dispatchCount >= limits.maxDispatches`）：
  - 即使 `budgetExceeded` 为真，仍照常运行 `publishVisibleMilestones`、`recoverExpiredTasks`、`deliverPendingOutbox` 以及把已满足批准数的审查标记为 `task.completed`，保证已在跑的任务能正常收尾且租约超时能释放；
  - 抑制所有新派单（`requestPlanning`、`dispatchReadyTasks`、`requestReview`、`requestSynthesis`、`requestReplan`）并跳过 `stranded` 中断检查；
  - 当不再存在任何活跃 dispatch 且 `!isTerminalTeamRun(state)` 且 `state.phase !== "waiting_user"` 时，追加 `run.waiting_user`（`waitingKind: "budget"`），并发布 `kind: "budget_limit"` 的群消息（correlation `team:${runId}:budget:${state.budget.extensions}`）：“本次任务已用时 X / 已执行 N 步，达到预算上限。继续（预算增加 50%）还是停止？”
- `decision` 路由 `{ kind: "budget", decision: "extend" }`：追加单个原子事件 `run.budget_extended`（要求 `phase === "waiting_user"` 且 `waitingKind === "budget"`；将所有非零 limits 乘以 1.5 并向上取整，`extensions += 1`，`retryGeneration += 1`，恢复 `phase = state.plan ? "running" : "planning"`，清除 `waitingKind` 与 `waitingReason`；不计入 `schedulingSteps`），随后 `reconcile("user_resumed")`。
- `{ kind: "budget", decision: "stop" }`：调用现有的 `cancelRun`。
- `kind: "budget_limit"` 消息在 UI 中渲染“继续”“停止”两个按钮卡片（处理后只读），且因为 `isCurrentRoomQuestion` 要求 `waitingKind === "question"`，不会被误当作文本问答回复。

`schedulingSteps` 熔断保持不变，作为最后一道防线。

### 11.3 测试

文件：`lib/team-coordinator-budget.test.mjs`（通过注入 `now` 控制时间）

| ID | 场景 | 断言 |
| --- | --- | --- |
| BG-1 | dispatchCount 达到上限 | 不再派发新任务；活跃任务结束后进入 `waiting_user/budget`，出现 `kind: "budget_limit"` 消息 |
| BG-2 | 时长超限 | 同上 |
| BG-3 | extend（经 decision 逻辑） | limits ×1.5，`extensions === 1`，Run 恢复派单；用 `/resume` 直接恢复被 409 拒绝 |
| BG-4 | stop | Run 变为 `cancelled` |
| BG-5 | 限制为 0，或旧日志无 `budget` 字段 | 永不触发 |
| BG-6 | 运行中修改房间预算 | 当前 Run 的 limits 不变 |

---

## 12. F9：看板与可观察性（解决 G11）

`RoomWorkspace.tsx` 只负责组合；新组件全部放在 `components/room-team/` 下。

### 12.1 顶部进度条 `RunProgressBar.tsx`

在房间标题栏与置顶目标（`renderPinnedGoal()`）下方、有活跃 Run 时显示（消息流底部的 `RoomTaskSummary` 保留，作为滚动到底部时的快捷摘要）：

```text
[■■■■■□□□] 5/8 完成 · 2 进行中 · 1 审查中 · 等待你确认       [查看看板]
```

- 统计范围：所有 `kind` 的任务，`skipped` 不计入分母；
- 状态文字的优先级：`waiting_user`（按 `waitingKind` 区分文案）> 重规划进行中（“协调者正在调整计划”）> `integrating` > 普通运行；
- 点击后打开任务面板（复用现有的 `openTask`）。

### 12.2 任务看板 `RunTaskBoard.tsx`

替换 `renderTasks` 中的 `<ol className={styles.taskTimeline}>`，Run 级别的信息（目标、阶段、重试/停止按钮、证据、产物）保留原样。

- 按列分组：待开始（pending/ready）｜进行中（dispatching/queued/running）｜审查中（submitted/reviewing/changes_requested）｜已完成（completed/skipped）｜需处理（blocked/failed/interrupted/cancelled）。窄屏（面板宽度 < 560px）时改为按分组折叠的纵向列表。
- 任务卡片显示：标题、负责人头像和名字、`attempt/maxAttempts`（>1 时高亮）、依赖数量（hover 显示依赖标题）、集成任务的徽标、高风险的 ⚠。
- 点击卡片打开 `TaskDetailDrawer.tsx`，展示：描述、验收标准、依赖（可点击跳转）、handoff（deliverables、decisions、openIssues、notes、changedPaths）、尝试历史 `history`、协调者说明、审查意见（按轮次）、本任务的证据与产物，以及“跳到相关群消息”（按 `taskId` 查找消息）。
- 重规划日志：Run 详情底部增加“计划调整记录”折叠区，列出 `replan.log`。

### 12.3 测试

| ID | 文件 | 断言 |
| --- | --- | --- |
| U-1 | `components/room-team/RunProgressBar.browser.test.mjs` | 给定 fixture run，计数和文案正确；skipped 不计入分母 |
| U-2 | `components/room-team/RunTaskBoard.browser.test.mjs` | 各状态出现在正确的列；attempt > 1 时有高亮属性 |
| U-3 | 同上 | 点击卡片打开抽屉，显示 handoff 和 history；Esc 关闭（复用 `useFocusTrap`） |
| U-4 | 同上 | 窄屏布局切换 |
| U-5 | `lib/room-ux-contracts.test.mjs`（扩展） | 新增的 i18n key 中英文齐全 |

浏览器测试按现有 `*.browser.test.mjs` 的方式编写（参考 `components/RoomMembers.browser.test.mjs`）。

---

## 13. 实施顺序（PR 拆分）

每个 PR 都必须：在同步后的 `main` 上开发；附带 `changelog.d/<唯一标识>.<类型>.md`；运行 `node_modules/.bin/tsc --noEmit`、`npm run lint`、`npm run test:team`、`node scripts/run-tests.mjs --check-ownership` 以及该 PR 新增或修改的测试文件；在 PR 描述里如实写明执行了哪些检查、结果如何。**禁止运行 `next build`。**

| PR | 内容 | 依赖 | 完成定义 |
| --- | --- | --- | --- |
| PR-0 | 纯重构：新建 `lib/team/`；迁出 `assignment.ts`、`milestones.ts`、`context-builder.ts`（含 `dynamicTeamContext`）；抽出 `lib/team-test-helpers.mjs`。**行为零变化** | — | F1-4、F3-1 回归测试通过；现有 `npm run test:team` 全部通过；`team-coordinator-service.ts` 行数下降 |
| PR-1 | F1 名册注入 + F7 接单回执 + B1 修复 | PR-0 | F1-*、A-*、I-8 通过 |
| PR-2 | F2 交接单与尝试历史 | PR-0 | F2-* 通过 |
| PR-3 | F3 返工亲和与故障转移 | PR-2（依赖 `history`） | F3-* 通过 |
| PR-4 | F4 重规划（reducer → 工具 → 协调器 → 里程碑消息） | PR-2、PR-3 | R-*、C-* 通过；`npm run test:team:acceptance` 通过（20 轮） |
| PR-5 | F6 集成阶段 | PR-4 | I-* 通过 |
| PR-6 | F5 计划确认（后端 + API + 卡片 + 设置项） | PR-4 | P-* 通过 |
| PR-7 | F8 预算 | PR-6（复用 decision 路由） | BG-* 通过 |
| PR-8 | F9 看板 UI | PR-2、PR-4 | U-* 通过；完成 §16.2 的人工验收清单 |

changelog 片段建议：PR-0 用 `internal`；PR-1 ~ PR-7 用 `feature`；B1 单独写一条 `fix`。

---

## 14. 代码改动地图

### 14.1 新增文件

```text
lib/team/
  assignment.ts            派单打分（迁移 + F3）
  context-builder.ts       隐藏执行上下文拼装（迁移 + F1/F2/F4/F6）
  milestones.ts            群消息里程碑（迁移 + F2/F4/F5/F7）
  handoff.ts               交接单校验
  reducer-history.ts       尝试历史追加
  reducer-replan.ts        replan / plan.revised / plan approval / budget 的 reducer handler
  plan-revision.ts         TeamPlanRevisionOp 的应用与 DAG 校验（纯函数，reducer 调用）
  replan-coordinator.ts    重规划触发与请求
  replan-tool.ts           submit_replan 工具实现
  integration.ts           集成任务判定与生成
  plan-approval.ts         planNeedsApproval
  run-decisions.ts         plan_approval / budget 决策处理
  budget.ts                预算检查
  *.test.mjs               对应单元测试
lib/team-test-helpers.mjs  FakeRouter、waitFor、房间 fixture
lib/team-coordinator-replan.test.mjs
lib/team-coordinator-plan-approval.test.mjs
lib/team-coordinator-integration.test.mjs
lib/team-coordinator-budget.test.mjs
app/api/rooms/[id]/runs/[runId]/decision/route.ts
components/room-team/
  RunProgressBar.tsx
  RunTaskBoard.tsx
  TaskDetailDrawer.tsx
  PlanApprovalCard.tsx
  room-team.module.css
  *.browser.test.mjs
```

### 14.2 修改文件

| 文件 | 修改 |
| --- | --- |
| `lib/team-types.ts` | §5.1、§7.2、§8.1–8.2、§10、§11.1 的类型；新事件；`TEAM_DEFAULTS` 新常量（`maxReplans`、`maxTaskAttemptsHardCap`、`maxWallClockMs`、`maxDispatches`） |
| `lib/room-types.ts` | `CollaborationRoom["coordination"]` 同步增加 `planApproval`、`adaptiveReplan`、`budget`；`RoomMessage.kind` 增加 `"plan_approval"` 与 `"budget_limit"` |
| `lib/rooms/storage.ts` | `parseRoom` 中补齐 `planApproval`、`adaptiveReplan`、`budget` 的缺省值 |
| `lib/rooms/members.ts` | `createRoom` 初始化 `planApproval: "never"`、`adaptiveReplan: true`、`budget`；`configureRoomCoordination` 支持校验并持久化这三个字段 |
| `app/api/rooms/[id]/route.ts` | `body.action === "configure"` 透传 `planApproval`、`adaptiveReplan`、`budget` |
| `lib/team-run-store.ts` | `CreateTeamRunInput` 增加 `sourceMessageId`、`budgetLimits` 并在 `createTeamRun` 写入 `run.created`；`maxSerializedEventBytes` 放宽 `task.submitted`（256 KiB）与 `plan.revised`（8 MiB） |
| `lib/team-run-reducer.ts` | 合并新的 handler 对象；`run.created` 持久化 `sourceMessageId` 与 `budget`；`deriveReadyTaskIds` 增加 replan 判断；`plan.submitted` 按 `previousPlan?.revision` 校验 revision；`run.resumed` 校验 `waitingKind`、清除 `waitingKind`、处理 `resumeWithReplan`；`task.dispatch_requested` 处理集成任务的 phase；`schedulingSteps` 计数加入 `replan.requested`/`plan.revised`/`plan.approved`。**只做接线，不写业务逻辑** |
| `lib/team-coordinator-service.ts` | 调用 `lib/team/*`；`createRun` 快照 `budgetLimits`；`resumeRun` 持久化 `answerMessageId` 到 `guidance`；新增 `onUserGuidance`；`dispatchPrompt("replan")` 文案；把需要注入的方法改为 `@internal` 公开；B1 修复 |
| `lib/team-tool-service.ts` | `submitTeamTask` 支持 handoff 校验；`submitTeamPlan` 收紧为仅允许 `purpose === "planning"` 并支持 `risk` / `requestApproval` 和确认分支；新增 `submitTeamReplan` 转发 |
| `lib/team-assignment-view.ts` | `teamAssignmentText` 补充 task 的 `attempt`/`maxAttempts`/`assignedMemberId`/`kind`/`risk`/`history`/`coordinatorNotes` 及 run 的 `replan`/`budget`（同步更新 `lib/team-assignment-view.test.mjs`） |
| `lib/team-errors.ts` | 新增 `TEAM_HANDOFF_REQUIRED` 及 `STATUS_BY_CODE` 中的 `409` 映射 |
| `lib/room-question.ts` | `isCurrentRoomQuestion` 增加 `(run.waitingKind ?? "question") === "question"` 校验 |
| `extensions/piora-room.ts` | 顶部结构化分支新增 `submit_replan` 动作与参数 schema；`submit_task` 增加 `handoff`；`submit_plan` 增加 `requestApproval` 与 task `risk`；上下文改为调用 `context-builder.ts` |
| `lib/room-submissions.ts` | 运行中的 guidance 调用 `service.onUserGuidance`；`intent === "new_task"` 与 `startRoomIntakeTask` 两处 `createRun` 传入 `sourceMessageId` |
| `lib/room-creation.ts` | `createManagedRoom` 调用 `configureRoomCoordination` 时传入 `planApproval: "auto"` |
| `components/RoomWorkspace.tsx` | 接入新组件；`renderMessage` 豁免 `plan_approval`/`budget_limit` 系统卡片；`renderMessageBody` 渲染计划确认和预算卡片；`renderTasks` 按 `waitingKind` 显示对应操作 |
| `components/RoomUi.tsx` | `RoomTaskSummary` 在 `waiting_user` 时按 `waitingKind` 显示对应文案和跳转动作 |
| `components/RoomSettingsDialog.tsx` | 编排页签增加计划确认、自适应重规划、预算设置 |
| `lib/i18n/messages/room-ux.ts` | 新增扁平 camelCase 文案 key（中英文） |
| `package.json` | `test:team` 脚本增加 `lib/team/*.test.mjs` |
| `scripts/run-team-acceptance.mjs` | PR-4 起同时以多种子运行 `lib/team-coordinator-replan.test.mjs` |
| `docs/AGENT_TEAM_RUNTIME_DESIGN.md` | 顶部加一行指向本文的说明（不修改正文） |
| `docs/ARCHITECTURE_GUIDE.md` / `AGENTS.md` File Map | 登记 `lib/team/` 和 `components/room-team/` |

---

## 15. 禁止的捷径

1. **禁止**让协调者在提示词里“自己判断要不要重规划”来代替 §7.1 的代码触发。
2. **禁止**把重规划实现成“清空计划，重新 `submit_plan`”。已完成的任务、证据、产物必须保留。
3. **禁止**让 reducer 读文件系统、读房间或调用 router；reducer 必须保持纯函数。房间信息由工具层或协调器提前算好放进事件。
4. **禁止**服务器代码执行 `git merge`、`cherry-pick` 或 `apply`。
5. **禁止**为了让测试通过而放宽现有的门禁（证据、审查、租约、revision 校验），或删除、弱化已有断言。
6. **禁止**向 `team-coordinator-service.ts`、`team-run-reducer.ts`、`RoomWorkspace.tsx` 写入超过接线所需的业务代码。PR 合入后，这三个文件都不得超过 800 行。
7. **禁止**新增零散的 `globalThis.__*` 键；需要跨热重载的状态复用现有的 `__pioraTeamCoordinator` 和 `__pioraTeamReconcileLocks`。
8. **禁止**修改 TeamRun 的 schemaVersion，或写迁移脚本去改写旧的事件日志。
9. **禁止**在 `continue` 决定中吞掉失败或阻塞（工具层必须拒绝）。
10. **禁止**运行 `next build`，或在本地构建发布包。

---

## 16. 端到端验收

### 16.1 自动化黄金路径（加到 `lib/team-coordinator-replan.test.mjs`，名为 `golden path v2`）

房间：协调者 Lead、执行者 A（能力 `frontend`，worktree）、执行者 B（能力 `backend`，worktree）、审查者 R；`planApproval: "auto"`。

1. 用户发消息“给设置页加一个导出功能”→ 立即出现接单回执（A-1）。
2. Lead 提交 6 个任务的计划 → 出现确认卡片 → 用户 approve（P-3）。
3. B 完成接口任务，提交带 handoff 的结果 → R 审查通过 → 依赖它的 A 任务被派出，A 的上下文包含 B 的 handoff 与 commit（F2-7）。
4. R 对 A 的任务提出修改 → 重新派给 A（F3-2），上下文包含审查意见。
5. A 的另一个任务 block_task（“缺少设计稿”）→ Lead 分诊 → `revise`：skip 设计相关任务并更新依赖（C-1、R-7）。
6. 全部完成 → 自动插入集成任务给 Lead → 提交带运行时验证证据的 commit → R 审查通过（I-1）。
7. Lead 汇总并 `complete_run` → 出现 delivery 消息 → Run 为 `completed`。
8. 断言：整个过程中 Run 从未进入 `failed`；`replan.count === 1`；群消息里依次出现接单、计划确认、派单、提交、审查、计划调整、集成、交付各类消息，每类恰好一条，没有重复。

`npm run test:team:acceptance` 会以 20 个不同的种子运行 `team-coordinator-service.test.mjs`。PR-4 需要修改 `scripts/run-team-acceptance.mjs`，让它同时运行 `team-coordinator-replan.test.mjs`。

### 16.2 人工验收清单（PR-8，在 `npm run dev` 下进行）

- [ ] 新建 3 人团队群，发送一个真实需求，30 秒内看到接单回执；
- [ ] 计划确认卡片可以批准，也可以带反馈修改；修改后出现第 2 版计划；
- [ ] 看板的列分组、计数与群消息一致；点击任务卡片，能看到交接内容和尝试历史；
- [ ] 人为制造一次阻塞（例如需求里故意缺少关键信息），观察协调者先尝试内部解决，再向你提问；回答后流程继续；
- [ ] 把预算设得很小，触发后出现“继续 / 停止”按钮，两条路径都能正常工作；
- [ ] 刷新页面、重启开发服务器后，进行中的 Run 状态正确恢复。

人工验收的结果按实际情况写进 PR，未执行的项不能写成通过。

---

## 17. 待决问题（实现时如遇到，按默认处理并在 PR 中注明）

| 问题 | 默认处理 |
| --- | --- |
| `user_guidance` 每条都触发重规划，模型调用开销是否太大？ | 默认触发；如果用户反馈打扰，后续可加“仅当 guidance 提到计划/任务时触发”的启发式规则 |
| 集成任务应该派给协调者还是专门的 Integrator 成员？ | 默认协调者；如果团队里有成员声明了 `integration` 能力，`preferredMemberId` 改为该成员 |
| 预算是否要包含 token/费用？ | 本版本不包含（会话层目前没有统一可用的用量汇总）；只做时长和派单次数 |
| 计划确认卡片超时没人处理怎么办？ | 不自动批准；Run 一直停在 `waiting_user`，直到用户处理或取消 |
