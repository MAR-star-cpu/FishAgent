# PR14 review 修复与验证（2026-12-17）

> 当前范围以 [商品开关与原主开关联动](pr14-product-switch-scope-20261217.md) 为准：撤回账号默认关闭、账号开启时间门槛及设置页改动。下文仅保留之前提交的历史事实。

后续主线冲突解决和重新全量验收见 [PR14 合并冲突解决](pr14-conflict-resolution-20261217.md)；下文保留 `4209895` 修复时的事实。

## 行为与边界

- 基于 PR14 head `3ba7fbf4f99de67acd820dac471cb98ee752a828` 追加一个修复提交；不合并、不部署。
- 用户行为：自动回复等待存储准入检查时，运营者把收件人加入系统用户池，首次发送及重连发送必须在 socket 写入前拦截。人工聊天继续可用；普通买家及成功发送记录继续保留既有行为。
- 正式入口沿用 `/messages`、账号自动回复设置及既有 IM owner/outbox 链路；本次不修改 Web 路由、组件、CSS 或设计 token，因此没有 UI 样式变更和对应截图提交要求。
- `XianyuImService` 负责作用域、异步账号/商品准入及系统身份策略；`XianyuImClient` 在异步检查完成后、实际 socket 写入前执行同步 `beforeWrite`，首次发送和刷新 Token 后重试共用这一边界。新增参数为进程内可选回调，不改变外部 API/RPC 消息格式。
- 默认关闭保持不变；需要 AI 的测试账号通过正式设置服务显式开启，测试消息使用开启后的时间，不通过改生产默认值或全局环境变量绕过门禁。
- PostgreSQL `toMessage` 复用现有 `dateIso`，保留数据库 Date 的毫秒，避免新开启的账号/商品把同秒新消息判成开启前消息。无数据模型或迁移变更。
- Skill system prompt 只声明契约、事实、授权和隐私边界，不再指定工具名、业务关键词或固定调用顺序。

## 失败证据与回归

- 原自动回复测试集：258 项中 21 项失败。显式开启相关测试账号后 258/258 通过。
- 扩大到完整 API 测试时，再发现 13 个依赖默认开启的夹具；对应 29 项定向测试修正后全部通过。HTTP smoke、PostgreSQL smoke 和真实 DOM 验证夹具同样显式开启，系统用户负例因此不会被“账号本来已关闭”掩盖。
- 新增 WebSocket 回归使用本机 TCP/WebSocket 服务及真实 `XianyuImClient`，在异步准入期间原子替换用户池。将相同测试接到原 PR 源码，首次 wire 和 401 重连两个场景都因未拒绝发送而失败；修复后服务等待、首次 wire、重连三个场景全部通过，同时验证人工发送、普通买家正例及账号健康状态。
- PostgreSQL 精度回归在真实隔离数据库复现：期望 `.030Z`，旧 mapper 回读 `.000Z`。修复后 `findMessageByExternalRef` 和 `getMessage` 回读精确一致，自动回复成功持久化，重建应用后仍可读取消息和 run。夹具新增的账号设置也按外键依赖清理。
- 原 Skill prompt 的新回归因含固定工具名而失败；修复后技能安装、授权、目录检索、执行及持久化隔离测试通过。

原始失败/成功日志保留在本机临时目录，未提交凭证、运行时用户池、生产数据或采集档案。

## 验证命令

环境：Windows、Node 24.12.0、npm 11.6.2；本机临时 PostgreSQL 17 容器，随机回环端口；通过 `passwordTestDatabase()` 为每次数据库验证创建、迁移并销毁独立数据库。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | API/Web 通过；消息 mapper 修复后 API 类型检查再次通过 |
| `npm run build` | API/Web 通过；消息 mapper 修复后 API 构建再次通过 |
| `npm --workspace apps/api run test:auto-reply:unit` | 258/258，无跳过 |
| `node --import tsx --test apps/api/scripts/xianyu-system-user-reply.test.ts apps/api/scripts/pi-skills.test.ts` | 33/33，无跳过 |
| `npm --workspace apps/api run test:model-client` | 108/108，无跳过 |
| `node --import tsx --test apps/api/scripts/workspace-plan-io-alignment.test.ts apps/api/scripts/xianyu-im-gateway.test.ts apps/api/scripts/xianyu-im-owner-rpc.test.ts` | 37/37，无跳过 |
| `npm --workspace apps/web run test -- --run` | 115 文件、598/598，无跳过 |
| `npm run compose:config` | 3 项配置回归及 Compose 配置校验通过 |
| `node --import tsx apps/api/scripts/xianyu-system-users-e2e.mjs` | 本机 Chrome/CDP → 正式 React `/messages` → API → PostgreSQL → DOM 回读通过；历史系统消息、动态新增、未来 outbox 终止及人工发送均有断言；最终 mapper 修复后复验通过 |
| `node apps/api/scripts/auto-reply-postgres-smoke.mjs` | 传入上述独立迁移数据库的 `DATABASE_URL` 后通过；含毫秒精度、AI 消息/run 持久化和重建应用后回读 |
| `npm --workspace apps/api run test` | 最终 mapper 修复后完整复验通过：各组 18 + 2 + 365 + 25 + 17 + 51 + 105，共 583 项，无失败或跳过；后续全部 smoke 通过 |
| `git diff --check` | 通过 |

数据库浏览器验证通过 `PASSWORD_LOGIN_TEST_DATABASE_URL` 指向本机专用 `xianyu_password_login_test` 管理库；PostgreSQL smoke 使用 helper 创建的子数据库。不要将这些测试指向生产数据库。

## Plan 上下文审计

| 上下文 | 本次结论与证据 |
| --- | --- |
| Planner | `workspace-context.ts` 从注入工具及版本化 metadata 构造/验证步骤；本次未添加关键词或工具名路由 |
| Plan contract | `workspace-plan-contract.ts` 验证 schema、版本、绑定及输出事实；Plan I/O 6 项回归通过 |
| Strict Runtime | `pi-runtime.ts` 从持久事件恢复契约/事实；缺契约或策略版本不符仍记录 `PLAN_CONTRACT_UNAVAILABLE` / `PLAN_POLICY_UNAVAILABLE` |
| Agent/Skill prompt | 已移除本次 review 的 Deny：固定工具名、目录→文档→执行顺序及文件分享偏好。生成 prompt 的回归覆盖安装技能后的真实输出；本次改动未引入其他 Deny |
| Adapter dispatch | `WorkspaceCommandOrchestrator.executeModelTool`、`PiSkillManager.executeModelTool` 的工具分派仍在业务 adapter 内，不创建或重排 Plan steps |
| Instruction parser | 既有领域 instruction parser 仍限于 adapter；本次未把领域关键词注入 Planner |
| Replay/cache | 既有调用参数指纹/只读缓存用于既有工具结果复用，不新增或补全 Plan steps；确认与写入事件仍使相关读缓存失效 |

Provider wire：`pi-runtime.ts` 的 Responses/Chat 工具转换只保留公开 name/description/parameters，内部 `plan` 不发送给 Provider。确认恢复仍由 `waiting_confirmation` 加持久化确认事件推动；`test:model-client` 和 Plan I/O 中的恢复/重放用例通过。本次未运行完整真实 Skill 供应商的 DOM/数据库确认流程，不将受控模型结果当成外部供应商验收。

## 风险与回滚

- 验证只涉及本地隔离环境及受控第三方适配器，没有向真实闲鱼发送测试消息，也不代表生产会话或平台挑战已恢复。
- UI 及视觉回归对本次修复不适用；原 PR 的商品 UI 验收不因此自动通过。此提交保留原 PR 的合并冲突，未把当前 main 混入修复提交。
- 回滚通过后续 revert PR 恢复本提交；无需回退数据库结构。回滚会恢复发送期间热更新空窗及时间精度问题，需先关闭受影响账号的自动回复。
