# 阶段 7 实施说明 — M3 前置 + D+A 收尾

分支：`feat/stage7-m3-prep-daplus-wrapup`（基线：阶段 6 HEAD `b18f135b`，远端 main `4a152740`）
日期：2026-12-26

本阶段只做 M3（无人自动上架）的前置与 D+A（软删除 + 手动同步删除）收尾。**不做 M3 无人自动上架本身，不打开自动发布开关。**

## 1. M3 门禁逐项核对（D-13–D-15）

| 门禁项 | 要求 | 状态（2026-12-26） |
|---|---|---|
| 观察期 ≥ 14 天 | M1+M2 合并进 main 后跑满 14 天 | **未满足。** 观察期自 M1+M2 合并进 main 的 **2026-12-26** 起算，最早满 14 天是 **2027-01-09**。今天是第 0 天 |
| 人工确认发布 ≥ 20 件 | 至少 20 件经人工确认的发布 | **未满足。** M1+M2 刚合并，尚无人工确认发布计数（计数口径：`listing_publish_idempotency` 表中 `status='completed'` 且经人工确认流程的发布；见 §2） |
| 成功率 ≥ 90% | 发布成功率 ≥ 90% | **未满足。** 无运行数据，无法计算 |
| 零核查事件 | 观察期内无账号核查 / 限流事件 | **未满足。** 无观察记录（零事件必须是在 14 天观察期内实际观测到的零，不是“没跑所以没事件”） |

**结论：四项全未满足，无人自动上架开关保持默认关闭。** 阶段 7 不实现自动发布本身；M3 的开启条件是四项全部满足后另行决策，不在本阶段。

## 2. N-1 发布幂等执行键（M3 前必须完成）

### 设计

- 新表 `products.listing_publish_idempotency`（迁移 `088_listing_publish_idempotency.sql`）：`draft_id` + `idempotency_key` 唯一约束；`status` 为 `in_progress | completed | failed`；`request_fingerprint` 存请求摘要；`result` 存首次发布结果（jsonb）；`expires_at` 管过期。
- 键：客户端可传 `idempotencyKey`（请求头 `Idempotency-Key` 优先，body 字段亦可）；不传则服务端生成 `auto-listing-publish-<uuid>` 并返回。键格式 `^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`，非法 → 422。
- 指纹：请求参数的 SHA-256（排序后的 `imageIds`、`confirmPriceDeviation`、`categoryCode`、排序后的 `specOverrides`、`postageMode`、`postageMinor`、`location`）。**指纹取解析后的有效值**（2026-12-26 复审修复 N-2）：`categoryCode` / `postageMode` / `postageMinor` / `location` 缺省时取草稿 / prompt 默认值再哈希——“省略”与“显式填入相同值”不再误判 409（`input.location` 本不进 publisher 调用，故也不进指纹；`imageIds` 无草稿默认值，仍按原样哈希，显式全量列表与省略仍会哈希不同，是安全方向的误判，见 `publish-idempotency.ts` 注释）。
- 行为：
  - 同键同参数 → 返回首次发布结果（`replayed: true`），不重复发布；
  - 同键不同参数 → 409 `IDEMPOTENCY_CONFLICT`；
  - 并发同键 → 先到者执行，后到者 409 `IDEMPOTENCY_IN_PROGRESS`；
  - 守卫失败（每日上限、间隔、价格偏差、草稿状态）→ 键标 `failed`，可重试；
  - 已完成键 24h 内可重放；进行中租约 5 分钟，过期后可认领重做。
- 残留风险（已写进代码注释，不回避）：`publisher.publish()` 本身抛错时，闲鱼侧结果未知，键故意留在 `in_progress` 直到租约过期；租约过期后认领重做可能重复上架——与今天直接重试的行为完全相同。幂等键消除的是并发重复提交与已知成功后的重放，不是未知的 MTOP 结果。
- **复审修复（2026-12-26，独立审核 REQUEST_CHANGES 后）：**
  - **R1（PG claim 并发路径）：** `store-postgres.ts` 的 claim 改为 `INSERT ... ON CONFLICT (draft_id, idempotency_key) DO NOTHING RETURNING *`；零行返回时再 `SELECT ... FOR UPDATE` 走既有判定分支。旧的 `SELECT ... FOR UPDATE` 对不存在的行锁不住任何东西，并发同键都走到裸 INSERT，后到者拿 `23505`、事务 abort，catch 内重查得 `25P02` 而非承诺的 409。冲突目标与迁移 088 的普通唯一约束一致。PG 覆盖：fake-pool 测试（带真实 PG 的 abort 语义：23505 后同事务内再查得 25P02）+ pg-mem 交叉验证（迁移 088 可执行、无重复行、无 23505；pg-mem 的 `ON CONFLICT DO NOTHING RETURNING` 会返回已存在行，与真实 PG 返回 0 行不同，该分支由 fake-pool 测试按真实 PG 语义覆盖）。**真实 PG 并发验证 + 迁移 088/089 重放仍待真实环境。**
  - **R2（成功后记账失败）：** `auto-listing.ts` 的 `publish()` 在 `publisher.publish()` 成功后，`audit()` 与 `completeListingPublishIdempotency()` 改为 best-effort：抛错只记结构化日志（短错误码，不含商品正文），仍返回成功结果（含首次发布结果）。守卫失败 / 发布失败路径仍标 `failed` 可重试，不受影响。残留降级：`complete` 失败时键留 `in_progress`，租约过期后重试会得 `DRAFT_ALREADY_PUBLISHED` 而非重放——客户端已在首次成功调用中拿到结果，仅影响“丢了首次响应且 `complete` 又失败”的组合。
  - **N-1：** 重放时重读草稿返回已发布态，不再返回发布前快照（重读失败时回退快照，不让已成功的发布报失败）。
  - **N-3：** `record-retention-worker.ts` 的 worker 层错误改用与 service 层相同的 `shortError` 清洗（`message-retention.ts` 导出）。
  - **N-4：** 见 §8 末尾（`test:stage7` 未进主 test 脚本的缺口）。

### 文件

- `apps/api/src/publish-idempotency.ts`（新模块：键规范化、指纹、TTL/租约常量）
- `apps/api/migrations/088_listing_publish_idempotency.sql`
- `apps/api/src/auto-listing.ts`（`publish()` 认领 / 重放 / 冲突 / 失败标记）、`apps/api/src/app.ts`（发布路由传键）
- Store 方法见 `domain.ts`，实现见 `store-postgres.ts` / `store-memory.ts`

## 3. D+A 收尾：定时全量比对（方案 B）

- 新模块 `apps/api/src/conversation-sync-worker.ts`，接入 `worker.ts`（`CONVERSATION_SYNC_WORKER_ENABLED` 默认 true）。
- 节奏复用 `planXianyuChatRefresh`：白天 25–45 分钟、傍晚 45–90 分钟、夜间 90–180 分钟；退避复用 D-05（比对走的 `listConversations` / `listMessages` 本身带退避，429 后账号暂停 30 分钟，本轮跳过）。
- 会话级（每轮）：复用 `messages.ts` 的 `syncDeletedConversations` 差集逻辑（不重写），以 `markOnly: true` 运行。
- **先只做标记、不隐藏：** 本地有、远端无的会话只打标（`missing_since` / `missing_count`，前端会话列表显示琥珀色徽标「远端缺失×N」）；达到 3 次缺失 + 24h 宽限期的会话只计入 `wouldDelete`，**不**软删除、不隐藏。既有 3 次 + 24h 规则本身不动，手动「同步删除状态」按钮仍走原删除路径。
- **一周观察计划：** 自合并部署起跑满 7 天，只观察打标情况。观察期内每天核对：打标的会话是否确实在手机端已删除（抽查 ≥ 5 个/天）、有无误标（本地明明在、手机端也在却被打标）。7 天零误标后，再另行决策是否开启自动隐藏；误标 > 0 则先修比对逻辑，不开隐藏。
- 消息级（每账号每天一次，`CONVERSATION_SYNC_MESSAGE_COMPARE_INTERVAL_MS` 默认 86400000）：对最近 20 个会话（`CONVERSATION_SYNC_RECENT_CONVERSATIONS`）拉取远端消息列表（只读，`XianyuImService.listRemoteMessageRefs`，不导入），本地有、远端无且在远端页面时间窗口内的消息软删除（`reason='recalled'`）。远端拉取失败 → 跳过该会话，什么都不删；远端页为空或无时间戳 → 跳过；已标记远端缺失的会话不参与消息级比对。
- 多账号隔离：差集严格按 `accountId` 分隔，一个账号的失败不影响其他账号。

### 前端

- 会话列表：`ConversationList.tsx` 在远端缺失的会话旁显示「远端缺失×N」徽标（`messages.css` 的 `.messages-remote-missing-badge`，琥珀色——这是观察标记，不是删除警告，故不用红色），悬停提示首次缺失时间与“仅标记、尚未隐藏”。

## 4. 撤回 Spike 结论

见 `docs/operations/recall-spike-stage7.md`。代码层面已验证：`parsePushPayloadDetailed` / `parseOperationPushPayload` 没有任何撤回 / 删除操作类型的识别路径（全仓库 grep `recall|revoke|撤回` 零命中）。**本次无法在沙箱验证，方案 C 不实现，不硬造假撤回处理，不加永远走不到的解析分支。** 撤回兜底是 §3 的消息级比对（每天一次，最坏发现延迟 24h + 一轮）。真机 + 抓包验证步骤与通过/不通过判定标准写在 spike 文档里。

## 5. 消息保留 180 天

- 新模块 `apps/api/src/message-retention.ts`（`MessageRetentionService`）+ 保留期常量与截止计算（`record-retention-policy.ts`：`MESSAGE_RETENTION_DAYS = 180`，`messageRetentionCutoff`，钳制 1–3650）。
- 流程（顺序不可调换）：`created_at` 超过 180 天的消息 → 先写对象存储（`message-retention/{accountId}/{YYYY-MM-DD}/{messageId}.json`，复用 `object-storage.ts`）→ 再写归档记录（新表 `messages.message_archives`，迁移 `089_message_archives.sql`，`message_id` 唯一）→ 确认归档成功后才硬删原消息。
- 归档失败 → 不删、记错误（只记短错误码，不记消息正文）、下一轮重试；归档记录写入失败 → 整批不删；删除失败 → 记错误，下一轮重试（归档行已存在，不会重复归档）。
- 规则：软删除消息按同样的 180 天（以 `created_at` 为准，不是 `deleted_at`）归档后删除；归档记录里保留 `deleted_at` / `deleted_reason`。
- 接入：`RecordRetentionWorker` 增加可选 `messageRetention` 通道（`record-retention-worker.ts`），消息通道失败不影响 quarantine / audit 清理；`worker.ts` 接入，`MESSAGE_RETENTION_DAYS` 默认 180。
- 查询与恢复：`GET /api/v1/messages/archives`（按管理员范围，`accountId` / `limit` 可选）、`POST /api/v1/messages/archives/:id/restore`（按原 id 恢复，不重复建行）。

## 6. 顺手修：OpenAI 设置短密钥泄漏（阶段 6 遗留）

- `apps/api/src/openai-settings.ts`：`maskApiKey` 改为 `key.length <= 8` 时返回同长度全 `*`（删掉旧的 `length === 1 → '*'` 与 `length === 2 → 返回原 key` 泄漏分支）；`save()` 增加最小长度校验：API Key 短于 8 位 → 422 `VALIDATION_FAILED`（「API Key 长度至少 8 位」），只影响新保存，不影响已存配置的读取。做法与阶段 6 修 `image-provider-settings.ts:218` 相同。

## 7. 配置项

`.env.example` 新增：

```text
MESSAGE_RETENTION_DAYS=180
CONVERSATION_SYNC_WORKER_ENABLED=true
CONVERSATION_SYNC_RECENT_CONVERSATIONS=20
CONVERSATION_SYNC_REMOTE_MESSAGE_LIMIT=100
CONVERSATION_SYNC_MESSAGE_COMPARE_INTERVAL_MS=86400000
```

## 8. 未执行项（诚实记录）

- 真实 PostgreSQL 上重放迁移 088/089（仅 MemoryStore 覆盖；PG 语句靠 `store-postgres.ts` 实现与既有迁移写法，未在真实 PG 跑过）。2026-12-26 复审修复后仍是**未执行**：R1 的 PG claim 改为 `ON CONFLICT DO NOTHING`，沙箱内覆盖为 fake-pool 测试（PG abort 语义）+ pg-mem 交叉验证（SQL 可执行、无重复行、无 23505；pg-mem 的 `RETURNING` 行数语义与真实 PG 有偏差，见 §2），**真实 PG 并发 claim（一胜出、一得 `in_progress`）与迁移 088/089 重放仍待真实环境验证**，复审前置条件未完成。
- Chrome E2E（前端徽标只做了类型检查与构建，未在真实浏览器看效果）。
- Docker / Compose。
- 真实闲鱼发布（幂等键只在 MemoryStore + 模拟 publisher 上测过）。
- 真机 + 抓包验证撤回推送（见 spike 文档 §2–§3）。
- **`test:stage7` 未进 API 主 test 脚本**（`apps/api/package.json` 主 `test` 不含 `test:stage7`，与 `test:auto-listing-m1/m2` 同类缺口；仅 `docs/agent-worktree-registry.md` 阶段 7 登记行尾有记录）。复审时补记于此与验证日志，口径一致；是否把 `test:stage7`（及 stage5/6）接进主 `test` 脚本，属仓库级改动，不在本阶段顺手改。
