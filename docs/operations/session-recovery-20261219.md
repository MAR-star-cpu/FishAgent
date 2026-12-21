# 闲鱼掉线恢复修订（2026-12-19）

用户在 /accounts 查看消息在线状态。沿用账号 API、accounts.accounts 的 transport_status / transport_seen_at 和原有通知链路。无需迁移或变更 Cookie 格式。恢复任务仍由真实模式且启用密码登录的 API owner 启停，独立 worker 不启动第二份。

- 扫码和密码登录共用 IM 连接。连续三次缺失匹配的心跳响应后关闭旧连接。自动重连失败时按 0.5、1、2、4、8、16 秒退避，最多六次。仅匹配的心跳重置计数。验证、明确的授权错误停止本轮重连。用尽后需等待其他恢复入口或用户重新连接。
- 已保存密码的账号沿用 90 秒离线观察期。Cookie 检查使用已有账号租约，重连前复核权限、凭证代次和连接状态。进入密码登录前释放检查租约，由登录服务重新获锁并复核任务。网络故障从 15 秒退避至 5 分钟，安全验证暂停密码恢复并在 30 分钟后重新检查状态。手动验证仍可用。
- 不写入实验凭证，不记录敏感响应。上线后按账号比对新心跳、验证事件、掉线时长与通知送达。平台要求验证时仍需用户配合。回滚通过 PR 撤回本次提交并按原流程部署，无数据回填。

## 部分验证

Node 24.12.0，apps/api 下运行 tsc -p tsconfig.json、node scripts/xianyu-cookie-jar-smoke.mjs 和以下命令。使用 PASSWORD_LOGIN_TEST_DATABASE_URL 指向本机隔离测试库，156 项通过，含真实本机 WebSocket 断线重连和 PostgreSQL 租约测试。docker compose config --quiet 通过。

```powershell
node --import tsx --test scripts/password-login.test.ts scripts/password-login-http.test.ts scripts/password-login-iv.test.ts scripts/password-login-postgres.test.ts scripts/credential-fencing.test.ts scripts/xianyu-im-gateway.test.ts scripts/account-login-recovery.test.ts scripts/xianyu-account-health.test.ts scripts/xianyu-im-credential.test.ts scripts/xianyu-im-native-recovery.test.ts scripts/xianyu-mtop-cookie-fallback.test.ts
```

本机无正式 Chrome。临时指定 Edge 的 SDK 用例 3 项通过。Edge 和 Chromium 的 CDP 登录 E2E 均在 920×572 提交按钮完整可点击断言失败，未走完页面与数据库回读。未改页面或放宽断言。完整 verify、正式 Chrome、独立审核、真实闲鱼及生产心跳和通知送达未验收。
