# ENV-0 migrations

这些 SQL 保留阶段 2 逻辑迁移编号：

- `001_auth_accounts.sql`：管理员、Session、账号、账号范围、登录会话。
- `003_catalog.sql`：商品、SKU 与商品素材引用；首个商品只读切片使用该迁移。
- `006_workspace_execution.sql`：ENV-0 所需幂等记录与 Outbox foundation。
- `007_observability.sql`：ENV-0 所需最小审计和健康快照。
- `008_login_session_expiry.sql`：为账号登录会话补充过期时间和查询索引，支持 waiting/expired/cancelled 轮询状态。
- `009_account_credentials.sql`：为账号保存管理员可管理的闲鱼 Cookie、Token、设备标识和校验状态；买家链路不提供该接口。

阶段 2 设计中的 `002_credentials`、`004_coupons`、`005_orders_messages` 仍属于后续纵向切片，不能在账号首片之前伪造为空实现。Compose 会按文件名顺序执行当前首片所需的最小集合；新增后续迁移时保持原编号和 expand/backfill/verify/switch/contract 回滚纪律。
- `010_login_session_verification_required.sql`：为二维码风控人工验证保留独立的 `verification_required` 登录会话状态。
- `015_messages.sql`：建立 `messages.conversations`、`messages.messages` 与 `messages.events`，支持 VS5A 历史读取、事件游标和 WebSocket 断线补偿；当前只读首片不包含发送/接管写入。
- `018_orders.sql`：建立 `orders.orders` 订单只读事实表及账号/状态索引；订单刷新按 `(account_id, order_no)` 幂等 upsert，交付记录仍由后续 VS4B/C 迁移承接。
- `019_order_display_fields.sql`：为订单补充可选 `buyer_nickname` 字段；订单读取会按账号从本地会话与商品表聚合缺失的昵称和商品名称，前端不再用买家姓名或商品 ID 回退展示。
- `020_order_buyer_avatar.sql`：为订单补充可选 `buyer_avatar_url` 字段，支持订单头像持久化并与本地会话头像聚合。
- `018_credential_store.sql`：为 S4-VS7A 建立账号级 `accounts.credential_refs` 与 `accounts.credential_values`；仅支持 `api_key/model_client`，保存 provider/alias/status/version/last_rotated_at 与 AES-256-GCM 密文、key_version、checksum、metadata_json。API 默认只读 CredentialRef 脱敏投影，不返回明文。
- `025_auto_reply_inbound_inbox.sql`：建立自动回复入站 inbox，提供持久化队列状态、重试/死信字段与账号/消息幂等约束。
- `026_auto_reply_inbound_alias_quarantine.sql`：建立 history/live 外部消息引用别名表与解析失败隔离表。
- `027_auto_reply_inbound_lease_expiry.sql`：为入站 inbox 补充显式租约过期时间和索引，支持多 worker 竞争 claim 与旧 worker fencing。
- `029_product_xianyu_updated_at.sql`：为商品保存闲鱼侧更新时间，并支持显式按闲鱼更新时间排序；不再把本地 `updated_at` 当作闲鱼更新时间。
- `030_product_xianyu_list_rank.sql`：保存闲鱼商品列表返回顺序，支持商品目录按闲鱼页面顺序展示；未出现在最近一次同步结果中的商品排名置空并排在末尾。
- `029_coupon_batch_sequence.sql`：为卡券批次增加从 1 开始的业务编号；UUID `id` 继续作为内部主键和外键，API `batchId`/`id` 对外返回该序号，作废/删除后的序号可被新批次回收。
- `031_product_automation.sql`：建立商品级四类自动化配置表，按商品唯一保存规范化 JSON、账号归属、版本和摘要；批量保存使用应用事务，卡券批次通过现有 `coupon_batches` 校验账号与生命周期状态。
- `033_coupon_reservations.sql`：增加卡券 reservation 与 reservation item 审计表；reserve 使用批次/卡券行锁，commit/release/lease expiry 保持幂等并支持失败重试重开。

## 031 商品自动化迁移纪律

- Apply：确认 `003_catalog.sql`、账号范围和 `013_coupons.sql` 已应用后执行；SQL 可重复执行，新增表不修改既有商品/卡券数据。
- Verify：检查每个 `product_id` 至多一条配置、`config_version > 0`、账号与商品一致；执行 API smoke 验证首次读取默认版本 `1`、保存后复读和批量事务回滚。
- Rollback：先停止自动化配置写入和 Worker 读取，保留配置表与审计；应用回退到默认关闭行为，不删除已产生的订单/卡券交付历史。待确认无旧版本依赖后再按 contract → switch → verify 处理，不直接删除配置表。
- `031_auto_reply_repair_state.sql`：建立自动回复 repair runtime 的会话状态、审核记录和发送后结果回读基础表；保留旧 `auto_reply_runs` 兼容读取。
- `032_auto_reply_inbound_source_ordering.sql`：为入站 inbox 保存 live push 可提取的 source event id/sequence，兼容缺失序列的旧消息并支持 repair runtime 审计回放。
- `033_auto_reply_review_lifecycle.sql`：为 Outcome Review 补充 resolved/closed 生命周期时间戳，支持 worker/reconcile 审计回读。
- `034_auto_reply_send_outbox.sql`：为自动回复 live sender 补充 payload、外部消息引用、租约与本地出站消息回写字段，支持 requestId 幂等和崩溃恢复。
- `035_auto_reply_policy_registry.sql`：建立账号级自动回复 repair PolicyConfig 版本注册表；ACTIVE 指针唯一、历史版本可回滚，策略 JSON/hash 保持不可变。
- `037_coupon_asset_refs.sql`：为卡券图片建立对象存储引用表；数据库只保存 `storage_key`/MIME/checksum 等元数据，图片字节写入现有 S3/MinIO 兼容对象存储，旧 Data URL 由读取链路懒迁移。
- `038_remove_coupon_quark_fields.sql`：删除卡券批次中不再使用的夸克链接和提取码列；不保留兼容读取。
- `041_remove_coupon_delivery_scope.sql`：将历史卡券批次统一归一化为可发货后删除 `delivery_scope` 列；卡券不再区分系统/运营/买家范围。
- `042_remove_automation_ledger_sent_quantity.sql`：清理历史自动化执行账本结果中的 `sentQuantity` 字段；数量只属于内部卡券 reservation，不再作为账本结果对外暴露。
- `046_workspace_platform_takeover_actions.sql`：扩展 Workspace Confirmation action 白名单，覆盖商品编辑/知识库/自动化、卡券管理和模型配置。
- `047_order_delivery_records.sql`：建立订单交付记录、幂等键、attempt、外部结果与失败恢复字段；复用现有 execution outbox，不删除已成功订单交付历史。
- `050_model_provider_routing.sql`：建立账号级 Model Provider 路由偏好、routing version、单调 config generation 序列及 Redis mirror 所需的持久化边界；不修改 Provider 凭证和密钥，回滚时保留历史路由记录并关闭手动切换写入。
- `051_auto_reply_quarantine_retention.sql`：为入站 quarantine 的按时间分批清理增加并发建索引。
- `052_auto_reply_quarantine_autovacuum.sql`：降低 quarantine 表 autovacuum 触发阈值，避免分批删除产生长期 dead tuples。

## 051 入站 quarantine 保留与运维纪律

- Worker 对 quarantine 和 audit_events 统一固定保留最近 72 小时，每分钟每表最多 20 批（每批 10,000 行）或 15 秒；`RECORD_CLEANUP_BATCH_SIZE`、`RECORD_CLEANUP_POLL_MS` 仅控制吞吐，旧 `INBOUND_QUARANTINE_*` 失效。
- 保留窗口同时适用于已解决、未解决及关键审计记录；quarantine 只保留摘要/预览，不是可无限期重放的消息队列。普通自动化 skipped 和相同系统推送按小时合并计数，关键审计在窗口内保持明细。
- 051 使用 `CREATE INDEX CONCURRENTLY`，单独成文件且迁移执行器不得把该 SQL 包在显式事务中；052 的表参数 DDL 保持独立，避免与 051 合并成多语句事务请求。
- 若 051 在构建索引期间失败，迁移执行器重试前会检查并并发删除同名 `indisvalid=false` 索引，再重新创建；发布后可用 `pg_index.indisvalid` 做一次验收确认。
- DELETE 只阻止表继续增长并让空间进入 PostgreSQL 可复用池，不保证立即缩小数据卷；既有 backlog 清理后，低峰执行 `VACUUM (ANALYZE) messages.auto_reply_inbound_quarantine`，需要立即归还文件空间时再单独评估 `VACUUM FULL`/`pg_repack`。
- 发布验收至少检查：worker 日志出现 `recordRetentionDays=3`，两表过期条数清零，`pg_stat_user_tables.n_dead_tup` 未持续失控。
- 071 将已核验发货恢复证据回填到 `orders.delivery_send_steps.recovery_verified_at`；072–074 单独在线创建审计时间索引和两表唯一去重索引，残留无效索引由迁移器重建。必须先停止旧 API/Worker、完成迁移，再启动新进程和清存量；清理审计后不可回滚至依赖 audit 判断恢复保护的旧版本。详见 [运维说明](../../../docs/operations/record-retention.md)。
- 077 为 `messages.conversations` 与 `messages.messages` 增加软删除字段（`deleted_at` / `deleted_reason`，取值为 `user_deleted` / `remote_missing` / `recalled` / `retention`），为会话增加远端缺失追踪字段（`missing_since` / `missing_count`），并把 `messages.events` 的类型约束扩展为包含 `chat.message.deleted` / `chat.conversation.deleted`。API 只做软删除、不真删数据；新消息到达会恢复被软删除的会话及其历史。回滚时先停用新读流量、保留字段用于审计，确认无旧版本依赖后再按 contract → switch → verify 处理，不直接删除消息历史。

迁移执行顺序以完整文件名的字典序为准，数字前缀在历史目录中允许重复（例如 `031_auto_reply_*` 与 `031_product_automation.sql`）；新增迁移应优先使用唯一前缀，并确保 SQL 幂等且依赖在完整文件名顺序下成立。

## 077 双文件共存（fork 与上游同号，2026-12-25 上游同步）

- `077_conversation_trade_role.sql`（上游）：为 `messages.conversations` 增加买卖角色字段（`trade_role` / `trade_role_source` / `trade_role_item_ref` / `item_seller_ref` / `trade_role_verified_at`）及角色索引。
- `077_message_soft_delete.sql`（本 fork，PR #5 D+A）：为 `messages.conversations` 与 `messages.messages` 增加软删除字段（`deleted_at` / `deleted_reason`）及远端缺失追踪（`missing_since` / `missing_count`），并扩展 `messages.events` 类型约束。
- 两个文件**都保留，不改名、不删除**：迁移器（`apps/api/scripts/migrate.mjs`）每次全量重放全部 `.sql` 文件（按完整文件名排序、无版本表），两个文件的文件名不同（`077_conversation_trade_role.sql` < `077_message_soft_delete.sql`），都会执行；两个文件的内容都是幂等的（`ADD COLUMN IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`），重放第二遍也不报错。
- 此后所有新迁移从 **`084`** 开始编号（上游已用到 `083`），不许再用 `078`–`083`。

## 084 卡密核销（阶段 3，D-06）

- `084_coupon_consume.sql`：为 `coupons.coupon_batches` 增加 `reusable boolean NOT NULL DEFAULT false`（只有明确标为可复用的批次，commit 时才把条目放回 `available`；其余批次 commit 即核销）；为 `coupons.coupon_items` 增加 `consumed_by_reservation_id`（引用 `coupons.coupon_reservations`，`ON DELETE SET NULL`）与 `consumed_by_order_no`（核销账本：哪条预留、为哪个订单核销了这条码），以及 `consumed_by_order_no` 的部分索引。
- SQL 全部幂等（`IF NOT EXISTS`），重放第二遍不报错；`reusable` 列缺失的旧库上，应用代码把缺失值按 `false` 处理，但新建批次的写入依赖该列——先跑迁移再发新版。
- 回滚：只回退应用到旧版 commit 语义（commit 放回 `available`），保留新增列用于审计，不删除已产生的核销记录。历史已发卡密的回填不走迁移，走 `apps/api/scripts/coupon-backfill-consume.mjs`（dry-run 默认，正式执行需显式 `--execute` 并先由人工看过 dry-run 结果）。

## 085 商品管理补齐（阶段 4，D-08/D-09）

- `085_product_management_stage4.sql`：为 `products.products` 增加软删除（`deleted_at` / `deleted_reason`）与归档账本（`archived_at` / `archived_from_status`，CHECK 约束限定为合法状态值）及已删除商品的部分索引；为 `products.product_skus` 增加规格（`spec_name` / `spec_value`）、库存（`stock_quantity`，CHECK >= 0）与卡券绑定（`coupon_batch_id`，引用 `coupons.coupon_batches`，`ON DELETE SET NULL`）及卡券绑定的部分索引。
- SQL 全部幂等（`IF NOT EXISTS`），重放第二遍不报错；应用代码在列缺失时按未删除/未归档/无规格处理，但归档、删除与 SKU 写入依赖新列——先跑迁移再发新版。
- 回滚：只回退应用到旧版（无归档/删除/SKU 管理），保留新增列用于审计；已归档商品恢复为 `archived_from_status`、已删除商品保留 `deleted_at` 标记，不做硬删除。同步永不复活软删除商品（`skipped_deleted`），回滚后该保护随应用版本一同回退，须先确认回收站为空或接受同步可能重新带回已删商品。

## 086 自动上架草稿（阶段 5 M1，D-12/D-13/D-15）

- `086_auto_listing.sql`：新建 `products.listing_drafts`（一次生成一行：提示词原样存档、可编辑的标题/卖点/描述/价格、参考摘要、警告、状态机 `generating/draft/ready/publishing/published/failed/archived`、发布回填、生成版本号、worker 认领 `claimed_at`）与 `products.listing_draft_images`（`source` 限定 `own/ai/reference`；`own/ai` 的行必须有 `storage_key`，`reference` 行永远没有可用于发布的 storage key——CHECK 约束与应用层硬拦截双保险）。
- SQL 全部幂等（`IF NOT EXISTS`），重放第二遍不报错；M1 不创建 `reference` 图片行（D-13 降级：参考检索为手动粘贴链接 + 手动参考价，见 `docs/operations/reference-search-spike-stage5.md`），但表结构已把硬拦截做死。
- 回滚：只回退应用到旧版（无自动上架），保留两张表用于审计；已发布的商品不受影响（商品行在 `products.products` 里，草稿只做回填）。

## 087 图片模型配置与生图预算（阶段 6 M2，D-11/D-12）

- `087_image_provider_and_listing_images.sql`：放宽 `accounts.credential_refs` 的 purpose CHECK 为 `('model_client', 'image_model_client')`（drop 后重建，幂等），图片模型配置复用同一套加密凭证库（ApiKeyCredentialService + credential-crypto，不另造密钥管理）；为 `products.listing_drafts` 增加 `image_generation_count integer NOT NULL DEFAULT 0`，每次生图尝试（初次生成 + 重新生成，成功失败都计）都消耗预算，单草稿上限 6 张。
- SQL 全部幂等（`IF NOT EXISTS` / `DROP CONSTRAINT IF EXISTS`），重放第二遍不报错；每账号仅一个生效图片配置由 `ImageProviderSettingsService` 在应用层保证（024 已去掉 `(account_id, kind, purpose)` 唯一约束，服务层做一账号一配置检查）。
- 回滚：只回退应用到旧版（无 AI 生图，草稿仍可走自有图片发布），保留 `image_generation_count` 列与放宽后的 purpose 约束用于审计；已生成的 AI 图行（`source='ai'`）保留在 `listing_draft_images`，发布守卫不变（reference 图仍硬拦 409）。

## 029 coupon batch sequence 迁移纪律

- Apply：先执行 `029_coupon_batch_sequence.sql`，再发布读取 `sequence_id` 的 API；迁移会创建全局 sequence、回填旧批次、校准下一值并建立唯一约束。
- Verify：确认非作废批次的 `sequence_id` 全部非空且唯一，空表首条为 `1`，新建批次按最小可用序号分配，删除/作废后下一批次可回收该序号；通过卡券 API smoke 覆盖数字 URL、旧 UUID URL 兼容、明细/商品关联映射和创建时间倒序。
- Rollback：保留 UUID 主键、外键和 `sequence_id` 列，先回退 API 到 UUID 输出/解析，再停用序号读写；不要删除审计历史或重建 UUID 外键。序号回收只影响作废记录的对外编号，不改变内部 UUID。

VS5A 回滚边界：先关闭 `/api/v1/conversations/{id}/events` 实时订阅入口，保留历史会话、消息与事件游标；若迁移需要回退，按 expand/backfill/verify/switch/contract 顺序先停止新读流量，再保留表结构用于审计和离线恢复，不直接删除消息历史。

## S4-VS7A credential store 迁移纪律

- Apply：在目标 PostgreSQL 上按顺序执行 `018_credential_store.sql`，确认 `accounts.accounts` 已存在且管理员账号 scope 可用；重复执行必须保持幂等。
- Verify：检查 `credential_refs` 与 `credential_values` 的 1:1 外键、`UNIQUE (account_id, kind, purpose)`、status/version/checksum 约束；通过真实 PostgreSQL 创建/列表/轮换/禁用/启用/撤销复读验证 ciphertext 不等于明文，API 响应不含 `apiKey`。
- Rollback：先停止 `/api/v1/credentials` 新写入并保留旧 CredentialRef、密文和审计；确认没有依赖 018 表的应用版本后，再按 contract → switch → verify 逆序回退。不得直接删除历史审计、旧密文或账号绑定凭证；轮换失败必须保留旧密文引用。
- 当前证据边界：`node apps/api/scripts/credential-store-smoke.mjs` 覆盖 MemoryStore 行为；`node apps/api/scripts/credential-store-postgres-smoke.mjs` 已在临时 PostgreSQL 上覆盖 migration `001`–`018`、ciphertext/key_version/checksum 复读与 API 脱敏。发布级 rollback、已有 volume 回退、旧 `auth.account_credentials` 双读单写兼容和恢复演练仍需单独证据。

## 078 账号级代理配置迁移纪律

- Apply：确认 `001_auth_accounts.sql` 已应用后按序执行 `078_account_proxy_settings.sql`；SQL 幂等，不修改既有 `accounts.accounts` 数据，老账号无记录时默认等价于 `direct`。
- Verify：验证 `accounts.account_proxy_configs` 的 `account_id` 外键、`mode='proxy'` 必填协议/主机/端口约束、`password_ciphertext` 密文落库不等于明文，以及账号硬删除 `purgeAccountRows` 自动清理该表。
- Rollback：先停止 `/api/v1/accounts/:id/proxy` 写入并将应用回退至不读取该表的版本，保留表结构和审计记录；确认无引用后再按 contract → switch → verify 处理。

## 079 账号级托管 Tailscale Exit Node 迁移纪律

- Apply：在 `078_account_proxy_settings.sql` 之后执行 `079_account_proxy_tailscale_exit_node.sql`；幂等扩展 `accounts.account_proxy_configs` 的 `mode` 约束以支持 `tailscale_exit_node`，并增加 `exit_node_ip`、`exit_node_name` 列与部分索引。
- Verify：验证 `mode='tailscale_exit_node'` 必填 `exit_node_ip`，且原有 `direct` 与 `proxy` 行保持完全兼容。
- Rollback：将 `tailscale_exit_node` 账号切回 `direct` 或 `proxy` 后再回退应用版本；保留新增列不做破坏性删除。
