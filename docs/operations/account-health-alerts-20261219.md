# 账号消息连接掉线提醒（第一版）

## 目标行为

闲鱼账号从已连接状态变为 `disconnected` 或 `failed` 时，系统为当前连接故障创建一次持久化风险通知。连接恢复后创建一次恢复通知。通知沿用现有账号风险通知接口，前端全局提示条会在账号仍有问题时持续显示，并提供账号页入口和“已知晓”操作。

## 实现边界

- 使用 `accounts.accounts.transport_episode` 标记一次连接故障，避免重复状态回调产生重复通知。
- `risk_alert_outbox` 新增 `transport_disconnected` 和 `transport_reconnected` 事件类型。
- MemoryStore 和 PostgreSQL Store 保持同一行为。
- 可通过 `ACCOUNT_ALERT_WEBHOOK_URL` 配置一个 HTTP(S) Webhook。未配置时继续只使用站内提醒。
- Webhook 最多重试 8 次，超时和非 2xx 响应进入指数退避，不阻塞站内通知或账号状态。
- 暂不自动绕过闲鱼安全验证，也不改变现有自动回复、自动发货和外部写操作的安全门禁。

## 验证

- API 类型检查通过。
- API 构建通过。
- `scripts/account-risk-state.test.ts` 5/5 通过，覆盖断开、重复断开和恢复通知。
- `scripts/account-alert-webhook.test.ts` 1/1 通过，覆盖 Webhook 投递和重复发送抑制。
- `scripts/config-security.test.ts` 3/3 通过，覆盖 Webhook URL 协议校验和超时配置。
- Web 定向测试 14/14 通过。
- Compose 迁移配置测试通过。
- PostgreSQL 真实迁移和持久化回归未执行，因为当前环境 Docker daemon 不可用。

## 后续风险

本版本的告警触发点是连接状态写入。如果 API/Worker 整体停止，系统无法在进程外发送通知。Webhook 只保证投递到配置的 HTTP(S) 接收端，不包含企业微信签名或第三方平台重试语义。下一版应增加独立健康监控，并覆盖浏览器关闭后的完整人工恢复流程。

## 追加验证与微信、邮件扩展（部分验证）

本节更新第一版的验证范围。新版独立轮询账号和心跳，原 Webhook 和站内提示仍独立工作。外部提醒只涉及账号健康。前端 /settings 的 NotificationPanel 使用 GET/POST /api/v1/accounts/:id/notifications，要求有效管理权限。POST 需 CSRF 和幂等键，版本冲突返回 409，测试间隔不足 10 秒返回 429。仅提供最近 20 条记录，密钥不回显。配置操作见根 README。

Worker 每 5 秒检查一次。连接心跳超过 15 秒视为异常，持续 60 秒排队；过期和验证立即排队，待首次连接略过。异常持续 15 分钟追加一次提醒，恢复稳定 10 秒后通知。修改配置重置计时。渠道独立投递，租约 90 秒，失败等待 15、30、60、120 秒，最多 5 次发送。撤权、配置替换或入队超过 30 分钟取消待发任务。已发出的请求无法撤销，进程崩溃后重试可能重复。服务受理不保证终端送达，参见 [PushPlus 接口](https://www.pushplus.plus/doc/guide/api.html)。Worker 或数据库整体不可用需另设外部监控。回退见迁移文档 083。

### 本地证据

- Node 24.12，npm run typecheck、npm run build 通过，保留 Vite 大包提示。npm --workspace apps/web test -- src/features/settings src/app 通过 68 项。
- 在 INVITE_TEST_DATABASE_URL 指向本机隔离 PostgreSQL 17 的环境，以 node --import tsx --test 运行 apps/api/scripts 下 notification-postgres、payment-risk-postgres、account-risk-state、config-security、account-alert-webhook 五个 .test.ts 文件，13 项通过，覆盖实际迁移、权限撤销、密文、重试、防重、提醒和恢复。npm run test:dev-compose 和 node --test apps/api/scripts/compose-migration-config.test.mjs 通过。
- 设置 CHROME_PATH 后运行 node --import tsx apps/web/scripts/e2e-notifications.mjs。Edge 159 CDP 通过真实设置页、API、隔离 PostgreSQL、双渠道保存、测试入队和受理记录回读。使用模拟外发，未向真实地址发送。1440×900 和 390×844 截图保存在本地 artifacts/notification-e2e。修复了窄屏标签截断，复测无横向溢出。
- BLOCKED 项包括正式 Chrome（本机缺失且下载超时）、全状态视觉基线与独立复核、真实供应商送达及生产环境验收。本轮未跑全量 verify，本分支基于 GitHub main 86313fa，未包含本地其他功能和工作流改动。通知接口拒绝使用默认开发密钥。未更改线上账号状态。
