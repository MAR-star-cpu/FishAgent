# 迁移执行记录

本目录记录阶段 5 新增迁移的 apply、verify、回滚边界和已有 PostgreSQL volume 处理方式。迁移脚本实际位于 `apps/api/migrations/`，本文件不替代 SQL。

## 081_account_transport_alerts.sql

- 内容：为账号连接故障增加 `transport_episode`，并允许风险通知事件 `transport_disconnected` 与 `transport_reconnected`。
- Apply：`npm run db:migrate`。迁移使用幂等 DDL，已有 PostgreSQL volume 必须显式执行迁移。
- Verify：连接从 `connected` 变为 `disconnected` 或 `failed` 时只生成一条断开通知，恢复连接后生成一条恢复通知，重复状态回调不重复生成。
- Rollback：先回退应用并停止新的连接通知写入，保留历史通知和 `transport_episode` 字段。不要在已有通知数据的数据库上直接删除字段或缩减事件约束。

## 082_account_alert_webhook.sql

- 内容：为账号风险通知增加 Webhook 投递状态、重试次数、下一次重试时间和错误摘要。
- Apply：`npm run db:migrate`。迁移使用幂等 DDL，已有 PostgreSQL volume 必须显式执行迁移。
- Verify：配置 `ACCOUNT_ALERT_WEBHOOK_URL` 后，Worker 对待发送告警执行 HTTP POST。非 2xx 或超时最多重试 8 次，成功后停止重试。未配置 URL 时不发送外部请求。
- Rollback：先将 `ACCOUNT_ALERT_WEBHOOK_URL` 置空并回退应用，保留投递字段和历史状态。不要直接删除已有投递字段。

## 043_workspace_confirmations.sql

- 归属切片：WS-VS-02 / `S4-VS6B` 商品发布确认子片。
- 前置：`006_workspace_execution.sql`、`001_auth_accounts.sql`、`034_auto_reply_send_outbox.sql`。
- 内容：创建 `workspace.confirmations`，增加 Run/Step/Account/Admin 外键、`(run_id, step_id)` 唯一约束、active step 部分唯一索引、状态和版本检查、运行查询与过期索引。
- Apply：`npm run db:migrate`；脚本使用 `CREATE TABLE/INDEX IF NOT EXISTS`，可重复执行。
- Verify：`node apps/api/scripts/workspace-confirmation-postgres-smoke.mjs`；临时 PostgreSQL 数据库执行 `001`–`043`，确认、取消、Outbox 入队和 Store 重开复读均通过。
- 已有 volume：不能依赖 Compose `initdb` 重新执行；必须在目标数据库执行 `npm run db:migrate`，并记录 `workspace.confirmations`、索引和约束存在后再开放确认写入。
- Rollback：应用先回退到不创建 Confirmation 的版本，保留历史确认、Run/Step、Outbox 和审计；不要在有数据的共享数据库直接 `DROP TABLE`。DDL 回滚待 `S4-ENV-RECOVERY` 的备份、恢复和兼容窗口演练后执行。

## 044_workspace_coupon_confirmations.sql

- 归属切片：WS-VS-03 / `S4-VS6B` 新增卡券确认子片。
- 前置：`043_workspace_confirmations.sql`、现有 `coupons` 域迁移和 `CouponService`。
- 内容：扩展 `workspace.confirmations.action` 检查约束，允许 `coupon_create`；不新增第二套卡券表，也不复制卡券正文。
- Apply：`npm run db:migrate`；脚本先删除旧 action check，再创建兼容 `product_publish | coupon_create` 的约束，可重复执行。
- Verify：`node apps/api/scripts/workspace-coupon-postgres-smoke.mjs`；临时 PostgreSQL 执行 `001`–`044`，确认、CouponBatch、Outbox 成功和 Store 重开复读均通过。
- 已有 volume：必须在目标数据库显式执行 `npm run db:migrate`，并确认 action check 已包含 `coupon_create` 后再开放新增卡券确认写入；不依赖 Compose `initdb` 重放历史迁移。
- Rollback：应用先停止新的 `coupon_create` Confirmation 写入并回退 API，保留历史 Confirmation、CouponBatch、Run/Step、Outbox 和审计；DDL 回滚待 `S4-ENV-RECOVERY` 完成兼容窗口演练后执行。

## 045_workspace_agent_settings_confirmations.sql

- 归属切片：WS-VS-04 / `S4-VS6B` 自动回复 Agent 配置修改子片。
- 前置：`044_workspace_coupon_confirmations.sql`、`022_auto_reply_agent_settings.sql`、`023_auto_reply_agent_account_scope.sql` 和 `AutoReplyAgentSettingsService`。
- 内容：扩展 `workspace.confirmations.action` 检查约束，允许 `agent_settings_update`；不新增配置表，也不复制 Prompt 或 Credential。
- Apply：`npm run db:migrate`；脚本先删除旧 action check，再创建兼容 `product_publish | coupon_create | agent_settings_update` 的约束，可重复执行。
- Verify：`node apps/api/scripts/workspace-agent-settings-postgres-smoke.mjs`；临时 PostgreSQL 执行 `001`–`045`，配置版本、Confirmation、Outbox 成功和 Store 重开复读均通过。
- 已有 volume：必须在目标数据库显式执行 `npm run db:migrate`，并确认 action check 已包含 `agent_settings_update` 后再开放 Workspace 配置写入；不依赖 Compose `initdb` 重放历史迁移。
- Rollback：应用先停止新的 `agent_settings_update` Confirmation 写入并回退 API，保留历史配置版本、Confirmation、Run/Step、Outbox 和审计；DDL 回滚待 `S4-ENV-RECOVERY` 完成兼容窗口演练后执行。

## 049_workspace_multi_confirmation.sql

- 归属：Workspace 确认后续跑修复。前置为 `043_workspace_confirmations.sql` 与 `048_workspace_confirmation_execution_plan.sql`。
- 内容：移除 `(run_id, step_id)` 的终身唯一约束及 active step 索引，改为同一 Run 同时最多一张 active 确认卡；已确认的历史卡继续保留，允许一个 Run 顺序执行多次受控写入。
- Apply：`npm run db:migrate`。迁移是幂等 DDL；发布时先应用迁移再启动允许多次确认的 API。
- Verify：`node apps/api/scripts/workspace-confirmation-postgres-smoke.mjs` 在隔离 PostgreSQL 完整迁移后，验证同一 Run/Step 第一张卡确认、第二张卡创建和最新卡回读。
- Rollback：先停用新的多次确认写入并回退应用。已有一个 Run 多张历史卡时不可直接重建旧唯一约束；保留 049 的扩展 schema，待备份和历史数据兼容方案审定后再做 DDL 回退。

## 083 账号通知渠道

执行 `npm run db:migrate` 创建 accounts.notification_settings 和 accounts.notification_jobs。用户与账号组合隔离密文、配置版本、异常计时和投递历史。旧应用忽略新增表。082 在首次加列时禁用历史 Webhook，重复执行不再重置待重试任务。隔离库验证见 apps/api/scripts/notification-postgres.test.ts。回退时停止新版 Worker，回退应用并保留表和加密密钥，重新启用前检查待发送任务。
## 趋势与监控扩展

084_product_trends.sql 创建 products.hot_samples、products.hot_watches，并扩展 accounts.notification_jobs 的 event、watch_id、hot_day、hot_message。迁移幂等，通知历史与趋势快照在回滚时保留。

采样由热点查询和商品详情持久化触发，HotWatchWorker 每 30 秒领取到期任务，具体任务成功后将下次检查推迟 6 小时。账号状态不是 connected、没有 15 秒心跳或管理权限撤销时不执行。失败记录 problem 并在 6 小时后重试。
