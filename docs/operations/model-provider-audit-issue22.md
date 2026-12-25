# 模型服务熔断审计重复写入（Issue #22）

## 行为与边界

健康账号的 5 秒扫描以及成功的 complete/stream 请求不产生熔断审计。真实熔断打开、探针开始、探针恢复和失败仍逐条记录，并且只记录发生事件的 provider role。初始化客户端失败记录一次 OPEN，复用客户端及后续扫描不重播。

`ModelClientService` 保留快照更新回调，另以 `onCircuitEvent` 传递事件发生时的 role 和完整快照；运行时在账号 guard 内检查删除、关闭及 service 身份，API 装配将单个事件写入既有审计仓储。事件快照在等待持久化前捕获，避免并发状态覆盖事件事实。审计异常不阻断熔断、回退和恢复。

扫描周期、Redis 快照持久化、due probe/lease、路由、公开 API、页面、数据库结构和 72 小时保留规则不变。本次不尝试优化 Redis 周期写入，不对熔断事件增加聚合。

## 回归证据（2026-12-17）

- 修复前，新增应用装配回归测试因 252 条多余熔断审计失败（120 次扫描、5 次 complete、1 次 stream）。
- 修复后，上述场景为零条；故障回退、恢复、探针超时和不支持端点共七条事件，全部归属 primary，没有健康 backup 事件。
- 新建隔离 PostgreSQL 数据库执行全部迁移后，同一测试验证实际审计表七行、每行 occurrence_count=1；隔离 Redis 验证 OPEN、revision、失败原因及 due probe 成员仍持久化。
- 单元测试覆盖并发失败不重复 OPEN、等待持久化期间的事件快照、审计异常、初始化失败以及换代/删除/关闭后的迟到探针回调。
- 完整 `npm --workspace apps/api test` 退出码 0：592 项 node:test 通过、零失败、零跳过，后续 API/Workspace/自动回复/商品/订单/模型 smoke 均完成。API typecheck、构建、模型相关 111 项、熔断专项 15 项与 HTTP smoke、Compose 配置及其三项依赖测试通过。
- 独立 agent 在 detached worktree 审核 `ce1289a`，结论 PASS、无未关闭阻塞项；独立执行 83 项相关测试、API typecheck、熔断专项、六项 Plan I/O 检查与 PostgreSQL/Redis 回归。审核发现测试账号固定 sellerRef 导致第二次运行撞唯一约束，随机化后由主 agent 和审核 agent 各自在同一测试库连续复跑两次通过。生产代码在审核后没有再修改。
- 后续按用户要求，在 `67794a950a4c09c032305109422221ce3ff32908` 完整执行根 `npm run verify`，退出码 0。前后端类型检查、完整 API 测试及 smoke、前端 116 个文件/601 项测试、账号代理专项、前后端构建、账号/消息/卡券 Chrome E2E、Compose 配置及 `git diff --check` 全部通过。整条链 node:test 累计 612 项通过、零失败、零跳过。
- 代理 Chrome E2E 使用独立 PostgreSQL 数据库；消息 Chrome E2E 验证 PostgreSQL/Redis、断线回填及去重时间线；账号和卡券 E2E 沿用现有隔离内存 fixture。根验收另起专用临时 PostgreSQL/Redis，迁移后执行，未连接业务数据。熔断审计 PostgreSQL/Redis 回归也在新库重跑通过。
- 完整根验收日志、汇总和本次生成的截图保存在本地忽略目录 `artifacts/issue22-root-verify/`；既有受跟踪截图的测试覆盖结果先复制留证，再恢复原文件，避免将生成证据混入 PR。
- PR 冲突处理：将 `origin/main` 的 `abfdc95` 合入功能分支；唯一冲突为 worktree 登记表双方追加记录，保留全部记录。业务源码与测试代码没有冲突且与此前完整根验收版本相同。同步后重跑模型/审计 41 项、Compose 15 项及 Docker 依赖 3 项、Compose 配置和差异检查均通过；没有将历史完整根验收结果冒称为在新合并提交上重新执行。

复现命令：

```powershell
npm run typecheck:api
npm run verify
npm --workspace apps/api run test:model-provider-failover
npm --workspace apps/api run test:model-client
# PostgreSQL/Redis 集成：先为隔离数据库运行 apps/api/scripts/migrate.mjs。
# 数据库名必须以 xianyu_provider_audit_test 开头；不得指向生产。
$env:MODEL_PROVIDER_AUDIT_TEST_DATABASE_URL='<隔离测试数据库 URL>'
$env:MODEL_PROVIDER_AUDIT_TEST_REDIS_URL='<隔离测试 Redis URL>'
node --import tsx --test apps/api/scripts/model-provider-audit.test.ts
git diff --check
```

新增回归已纳入 API 默认 test 与 test:model-provider-failover。HTTP 主备切换 smoke 验证真实认证、配置保存、运行时回退及路由版本冲突，但模型传输为隔离替身，不是外部模型服务验收。

## 限制与回滚

完整根 verify 及其 Chrome E2E 已通过；未修改页面、用户流程或生产。现有浏览器测试中的外部闲鱼授权/发送为隔离替身，账号及卡券测试使用内存 fixture，不能解释为真实闲鱼账号或所有页面的完整外部验收。未另外执行视觉基线像素比较；本次没有视觉变更，浏览器截图及布局断言不等于全产品高保真验收。

回滚使用 revert PR，不需要数据库迁移或运行配置修改；旧代码恢复后会再次产生重复审计。独立审核结论及最终验证结果在关联 PR 中记录。
