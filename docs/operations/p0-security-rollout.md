# P0 安全包上线步骤（阶段 1，D-01～D-05）

## 改了什么

- 凭证加密：新密文为 v2（scrypt，每条凭证独立随机盐）；v1（SHA-256）只读不写。
- 生产启动校验：`NODE_ENV=production` 时，未配 `CREDENTIAL_ENCRYPTION_KEY`
  或仍为公开默认值、或未配 `XIANYU_IM_OWNER_SECRET`，API 与 Worker 均拒绝
  启动（exit 1，日志指明缺哪个变量）。开发/测试环境不受影响。
- API 限流：登录类 5 次/分钟、写 60 次/分钟、读 300 次/分钟，超限 429 +
  `Retry-After`；Redis 不可用时退化为进程内存计数，不退化为不限流。
- MTOP 限流：429/限流错误码指数退避 1s→2s→4s→8s、最多 3 次；同一账号
  10 分钟 5 次限流后写操作暂停 30 分钟（读不受影响），熔断事件进账号健康记录。

## 上线顺序（两步走，不许跳步）

### 第 1 步：发双读版（本 PR）

1. 配好新密钥：生产环境设置一个足够长的随机
   `CREDENTIAL_ENCRYPTION_KEY`（≥32 字符），以及
   `XIANYU_IM_OWNER_SECRET`（≥32 字符，与凭证密钥不同）。
2. 部署本 PR（双读版）。旧密文仍能解密：先试新密钥，失败再试旧默认密钥。
3. 跑重加密任务（默认 dry-run，只报告不写库）：
   `node --import tsx apps/api/scripts/reencrypt-credentials.ts`
   确认报告后执行：
   `node --import tsx apps/api/scripts/reencrypt-credentials.ts --apply`
4. 审计确认：报告里 `reencrypted` 的行已全部写回，且新跑一次 dry-run
   的 `failed` 为 0、遗留 v1 行（除已过期的邀请码外）为 0。每次读到
   旧密文也会在读取时自动重加密并写审计 `credential_ref.reencrypted`。

### 第 2 步：发强拒版（另开 PR，不在本 PR 做）

审计确认零默认密钥密文残留后，另开一个 PR：

1. 将 `CREDENTIAL_LEGACY_FALLBACK_ENABLED` 设为 `false`（关闭旧默认密钥
   双读），重启后确认登录、模型配置读取均正常。
2. 此后生产启动校验即为强拒：未配密钥直接拒绝启动，不再有任何回落。

**不许跳过第 1 步直接发强拒版**：生产上已用默认密钥加密的 Cookie/账密
会当场读不出来。

## 回滚

- 双读版回滚：revert 本 PR 的合并提交；旧密文仍是 v1，可用旧代码读取。
  已重加密为 v2 的行旧代码读不了——回滚前确认 v2 行数量，必要时先用
  新密钥把 v2 行解密后以旧格式重写（脚本不提供该方向，需人工处理，
  因此回滚前先在 staging 演练）。
- 限流/退避回滚：各功能独立；限流中间件可通过下线本 PR 回滚，MTOP
  退避无持久化状态，直接 revert 即可。
