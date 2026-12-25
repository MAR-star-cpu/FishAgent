# PR14 合并冲突解决（2026-12-17）

> 当前范围以 [商品开关与原主开关联动](pr14-product-switch-scope-20261217.md) 为准：撤回账号默认关闭、账号开启时间门槛及设置页改动。下文仅保留之前提交的历史事实。

## 范围和验收

- 输入：PR14 `42098959fb8be1209b16c6089ed422e6d784ab0e`；当前主线 `04f568f0ccd78b0a4f55f34cc18fe8935f247251`。
- 在独立功能分支合入主线，仅推送 PR 的 `feat/xy-1213`；不合入 main、不部署、不强推。
- 用户行为保持：账号/商品自动回复默认值、开启时刻入队、系统用户热更新拦截、人工发送、账号代理和模型审计均保留。此前修复的消息毫秒精度和 Skill prompt 契约边界继续生效。
- 正式路由、UI 组件、鉴权、账号作用域、API/RPC 格式和数据模型沿用两侧既有实现。本次人工冲突解决没有改动 UI 样式，自动合入的上游 UI 与图片保留原提交内容。

## 六个冲突文件

| 文件 | 处理方式 |
| --- | --- |
| `apps/api/package.json` | 合并两侧测试入口，保留 PR 的入队/发送准入测试，以及主线 Provider runtime/probe/audit 测试；保留主线代理依赖 |
| `apps/api/src/app.ts` | IM 装配同时注入代理服务、入队门禁和发送门禁；保留代理切换时取消验证、重建连接及恢复监听回调 |
| `apps/api/src/xianyu-im-service.ts` | 保留主线代理参数的原有位置，在其后追加 PR 的两个门禁参数；既有直接构造调用不改变参数含义 |
| `apps/api/src/store-memory.ts` | 合并代理类型与商品自动回复类型，保留两侧仓储实现 |
| `apps/api/src/store-postgres.ts` | 同上，并确认 `toMessage` 仍使用保留毫秒的 `dateIso` |
| `docs/agent-worktree-registry.md` | 保留双方全部登记，新增本次独立工作区记录 |

主线已使用 078/079 作为代理迁移，因此 PR 的商品迁移重命名为 `080_product_auto_reply_enabled.sql` 和 `081_product_auto_reply_enabled_at.sql`，同步迁移文档。DDL 仍为 `ADD COLUMN IF NOT EXISTS`；迁移 runner 按文件名排序执行，已在隔离 PostgreSQL 验证两侧迁移共同执行。既有测试库已应用旧文件名时重复执行也不覆盖列数据。

## 本轮重新执行的验证

环境：Node 24.12.0、npm 11.6.2；依照合并后的单一根锁文件，在独立 worktree 安装依赖。使用临时 PostgreSQL 17、Redis 7 随机回环端口，未复用运营数据库或真实账号。

| 命令/路径 | 结果 |
| --- | --- |
| `npm run typecheck`、`npm run build` | API/Web 均通过 |
| `npm --workspace apps/api run test:auto-reply:unit` | 258/258，通过且无跳过 |
| `node --import tsx --test apps/api/scripts/account-proxy.test.ts apps/api/scripts/xianyu-system-user-reply.test.ts apps/api/scripts/model-provider-audit.test.ts apps/api/scripts/workspace-plan-io-alignment.test.ts` | 24/24，通过且无跳过 |
| `apps/api/scripts/account-proxy-postgres.test.ts` | 1/1，通过且无跳过；使用 helper 创建/销毁的隔离迁移数据库 |
| `apps/api/scripts/auto-reply-postgres-smoke.mjs` | 通过；包括消息毫秒、自动回复持久化和应用重启回读 |
| `node --import tsx apps/api/scripts/xianyu-system-users-e2e.mjs` | 正式 React `/messages` → API → PostgreSQL → 页面回读通过；覆盖系统用户热更新、旧 outbox 终止及人工发送 |
| `npm run verify` | 完整执行，退出码 0；API 601 项、Web 116 文件/602 项、代理配置 12 项/代理 4 项/代理 PG 1 项、全部 smoke、双端构建、代理/账号/消息/卡券 Chrome E2E、Compose 配置 3 项和 diff 检查均通过；无失败或跳过 |

全量验收使用 `DATABASE_URL` 和 `REDIS_URL` 指向上述临时依赖，先运行 `npm run db:migrate`；消息 Chrome E2E 使用 PostgreSQL/Redis 默认存储路径，没有用 memory 模式替代这一层。浏览器均为隔离本机 Chrome/CDP，外部闲鱼和模型调用使用测试替身，未向真实买家发送消息。

全量验收重新生成的 9 张消息/卡券测试截图保存在本工作区 `artifacts/pr14-conflicts-verify/docs/evidence/`，未将动态夹具画面覆盖正式视觉基线。本次人工解决结果与 Git 自动合并树的 Web 源码完全一致，没有额外 UI 调整。

## Plan 与风险边界

Planner、版本化 contract、strict Runtime、Provider 工具转换、adapter instruction parser 和 replay/cache 本次均无人工冲突或新规则注入；对照主线继续保留 PR 对 Skill prompt 固定工具名/顺序的删除。Plan I/O 回归已通过，内部 `plan` 继续由 Provider wire 转换剥离；确认恢复仍依赖持久化确认事件。未将业务 adapter 工具分派提升为 Planner 决策。

此轮验证不代表真实闲鱼扫码、平台挑战或真实外发验收。原 PR UI 视觉验收的范围与限制保持不变。本合并提交若需回滚，应通过后续 PR 回退相应功能；保留扩展列，避免删除已有商品和代理运行数据。
