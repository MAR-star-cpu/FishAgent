# 全系统最终核对报告 — OVERALL_PLAN 8 个阶段（阶段 8 收尾）

- 日期：2026-12-26
- 基线：远端 main `eea32f66e3c2ce53ff1f758188cccd194ca5c9bc`（PR #12 已合并）
- 本分支：`feat/stage8-wrapup-p2-cleanup`（阶段 8，未合入，待独立审核）
- 方法：逐项对照 OVERALL_PLAN 的决策与验收标准，代码落点以本基线 grep 核实；
  “已完成”指代码已合入 main 且有沙箱内测试覆盖；“未完成”指仍需真实环境或
  观察期数据；“不适用 / 延期”指 OVERALL_PLAN §1.9 明确不做的项。
  本报告不把沙箱结果说成真机验收，不把计划说成已实现。

## 1. 八个阶段逐项核对

| 阶段 | 内容 | PR / 合并提交 | 状态 |
|---|---|---|---|
| 0（基线） | D+A 消息软删除 + 手动同步删除 | PR #5 / `8a55bc3b`（2026-12-25） | ✅ 已完成（已合入 main） |
| 1 | P0 安全包：默认密钥双读、scrypt、Owner RPC fail-closed、API 限流、MTOP 退避 | PR #6 / `8411e1af`（2026-12-25） | ✅ 已完成，⚠️ 第二步待做（见 §4.5：强拒版须等“零默认密钥密文残留”审计） |
| 2 | 上游同步至 #48；两个 077 共存，新迁移从 084 起 | PR #7 / `818274de`（2026-12-25） | ✅ 已完成（两个 077 文件都在，见 §2 D-17） |
| 3 | 卡密核销 + 订单前端 + D+A 手动恢复 | PR #8 / `453a078b`（2026-12-25） | ✅ 已完成 |
| 4 | 商品管理：归档/删除/SKU/分类必填；下架 spike 未验证，只交付本地归档 | PR #9 / `e48d030d`（2026-12-26） | ✅ 已完成（下架真接口按 D-08 降级，未接） |
| 5 | 自动上架 M1：提示词 → 草稿 → 人工确认 → 一键发布 | PR #10 / `9e2c2fbb`（2026-12-26） | ✅ 已完成（参考检索按 D-13 降级为手动粘贴） |
| 6 | 自动上架 M2：云端图模型生图 | PR #11 / `4a152740`（2026-12-26） | ✅ 已完成（ComfyUI 按 D-11 延期） |
| 7 | M3 前置（幂等键）+ D+A 收尾（B 打标观察、180 天保留）；不做 M3 自动发布本身 | PR #12 / `eea32f66`（2026-12-26） | ✅ 已完成（开发部分；观察期与门禁见 §4.1） |
| 8 | 收尾与 P2 清理（本分支，时间盒 2–3 天） | 本分支，未合入 | ✅ 开发完成，待独立审核 + PR（见 §3） |

## 2. 决策 D-01–D-18 逐项核对

| 决策 | 内容 | 状态 | 证据 / 备注 |
|---|---|---|---|
| D-01 | 默认凭证密钥：生产未配拒绝启动，两步走（双读 → 强拒） | ⚠️ 部分完成 | 双读已落地（`config.ts:154` `credentialLegacyFallbackEnabled` 默认开；`credential-store.ts:28` 双读 + 重加密回写；生产未配拒绝启动见 `index.ts:8` / `worker.ts:17`）。第二步“强拒版”未发：须先审计确认零默认密钥密文残留，生产盘点未做（§4.5） |
| D-02 | 密钥派生 scrypt，带盐、双读迁移 | ✅ 已完成 | `credential-crypto.ts:28` `scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 })` |
| D-03 | Owner RPC 密钥未配则生产拒绝启动，敏感方法校验 HMAC | ✅ 已完成 | `config.ts:191` 生产未配提示拒绝；`xianyu-im-owner-rpc.ts` 校验路径在阶段 1 落地 |
| D-04 | API 限流三档（5/60/300），429 + Retry-After，Redis 令牌桶 | ✅ 已完成 | `app.ts:727` `RateLimiter` 挂载；`rate-limit.ts` 三档 + 429（Redis 不可用时退化为进程内存计数并告警，不退化为不限流） |
| D-05 | MTOP 429 识别 + 指数退避 + 单账号 30 分钟熔断 | ✅ 已完成 | `xianyu-mtop.ts` + `mtop-rate-limit.ts`（`MTOP_RATE_LIMIT_BACKOFF_MS` / `MTOP_RATE_LIMIT_MAX_RETRIES` / `MtopRateLimitCircuit`） |
| D-06 | commit = 核销；一次性码发完即 `consumed`；可复用批次例外；无发送凭证拒绝 commit | ✅ 已完成 | `store-postgres.ts:2146` `set status=case when b.reusable then 'available' else 'consumed' end`；`COUPON_COMMIT_WITHOUT_SEND_PROOF`（`store-memory.ts:1582`、`store-postgres.ts:2125`）；`consumedCount` 不再恒为 0（`store-postgres.ts:1861`）；回填脚本 dry-run 先行（阶段 3） |
| D-07 | 订单页发货/重试/取消三按钮 + 交付记录列表 | ✅ 已完成 | `GET /api/v1/orders/:orderNo/deliveries`（`app.ts:1885`）；前端 `apps/web/src/features/orders/` 三按钮 + 交付记录 tab（阶段 3；上游 #36 UI 已核对复用） |
| D-08 | 归档 → 删除 → 下架；下架先 spike，通过才接 | ✅ 已完成（降级） | 归档/软删已落地（`store-postgres.ts:490` `status <> 'archived'` 过滤）；下架 spike 结论为未验证，故未接真接口，只交付本地归档 + 应用内指引（`docs/operations/product-delist-spike-stage4.md`） |
| D-09 | SKU 只做管理，不做多 SKU 发布 | ✅ 已完成 | SKU 增删改查路由（`app.ts:2269` `/api/v1/products/:id/skus`）；发布仍强制单 SKU（`domain.ts:1867` 注释） |
| D-10 | 分类不再默认电子资料，推荐失败时强制人工选 | ✅ 已完成 | `product-publish.ts:156` 发布时 `422 CATEGORY_REQUIRED` |
| D-11 | 生图主力用云端图模型，ComfyUI 延期 | ✅ 已完成 | `image-generation.ts` + `image-provider-settings.ts`（image Provider 与文本 Provider 解耦）；生图失败降级为“请上传自有实拍图”，不阻塞整单 |
| D-12 | 图片三档：自有图优先、AI 图次之、闲鱼相似图只作参考；reference 图后端硬拦截；高风险复用开关默认关闭 | ✅ 已完成 | `auto-listing.ts:572,654` 两处 `409 REFERENCE_IMAGE_BLOCKED`；复用开关默认关闭，本规划不安排开启 |
| D-13 | 参考检索失败降级：手动粘贴链接 + 手填参考价 | ✅ 已完成 | spike 结论：仓库无闲鱼搜索接口，4 条候选路线均不可行/有风险，降级已落地（`docs/operations/reference-search-spike-stage5.md`） |
| D-14 | M3 无人自动上架：有门槛，默认关闭 | ⚠️ 未完成（门禁未满） | 见 §4.1：四项门禁全部未满足，开关保持默认关闭；本阶段不实现自动发布本身 |
| D-15 | 每日上限 10 件（M3 为 5 件）、间隔 ≥ 60s、价格偏离 ±30% 警告 / ±50% 硬拦截 | ✅ 已完成 | `auto-listing.ts:50` `AUTO_LISTING_DAILY_LIMIT = 10`、`AUTO_LISTING_MIN_PUBLISH_INTERVAL_MS = 60_000`、`AUTO_LISTING_PRICE_WARN_RATIO = 0.3` / `AUTO_LISTING_PRICE_BLOCK_RATIO = 0.5` |
| D-16 | 上游同步一次合到 #48，不挑 cherry-pick | ✅ 已完成 | PR #7；`git log main..upstream/main` 为 0 的验收由阶段 2 执行；#43 熔断与 D-05 重复处以后者为准 |
| D-17 | 两个 077 都保留，新迁移从 084 开始编号 | ✅ 已完成 | `077_conversation_trade_role.sql` 与 `077_message_soft_delete.sql` 都在；新迁移为 `084`–`089` 各一个，无重号 |
| D-18 | 手动恢复入口立即补；B 定时比对 + C 撤回验证排在自动上架后；保留期 180 天 | ⚠️ 部分完成 | 手动恢复（阶段 3）✅；B 定时比对 Worker 已落地为“仅打标、不隐藏”观察模式（§4.2）⚠️；C 撤回验证未实现——沙箱无法验证，真机 + 抓包待做，消息级比对（每天一次）为当前兜底（§4.3）；保留期 180 天 ✅（`message-retention.ts`，先归档对象存储、再删除） |

## 3. 阶段 8 已完成项（本分支）

1. **生产 compose 变量一致**：`compose.prod.yml` 第 71、127 行 `DATABASE_URL` 由写死的
   `postgres://xianyu:${POSTGRES_PASSWORD}@postgres:5432/xianyu_agent` 改为
   `postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}`，
   与文件顶部 `POSTGRES_DB` / `POSTGRES_USER`（第 6、7 行）同一组变量。
   覆盖：`scripts/compose-prod-config.test.mjs`（断言两处均为变量形式、无写死库名/用户名）。
2. **`.env.example` 补齐**：152 行 → 297 行。新增约 50 个运行时变量（含注释说明与代码默认值），
   其中阶段 5–7 新增的 worker 变量、对象存储、Tailscale 网关、会话有效期、备用模型别名、
   推理强度、God View 调试开关、前端 dev 开关等；`API_KEY` 与 `PI_API_KEY` 两套命名写清规则：
   同一模型凭证的三套别名（`API_KEY` / `OPENAI_API_KEY` / `PI_API_KEY`，及 BASE_URL / MODEL /
   PROVIDER / WIRE_API），按“先非空者胜出”顺序解析，只设一套、不要混用（`config.ts:101` 的
   `firstDefined` 顺序为准）。只写占位值，无真实密钥。
   覆盖：`scripts/env-example-coverage.test.mjs`（扫描 `apps/api/src` / `apps/web/src` /
   `apps/tailscale-gateway/src` 与两份 compose 文件，断言每个运行时变量都在 `.env.example`
   中或在测试专用 allowlist 里；另断言别名优先级注释存在、密钥行必须为空或占位值）。
   明确排除在外的是仅脚本读取的测试/诊断变量（`XIANYU_COPY_*`、` *_TEST_DATABASE_URL`、
   `*_EVIDENCE_DIR` 等）与宿主 OS 变量——它们不是服务端运行配置。
3. **`SellerAgent/` 归档说明**：`SellerAgent/README.md` 补“原型已归档”一节：不要删除、不要迁移、
   不要当业务实现；保留原因是它是 `apps/web` 的视觉基线（2026-09-19 事故复盘的对照来源），
   迁移会断掉文档与复盘里的引用路径。目录本身不动。
4. **`STATUS.md` 瘦身**：585 行历史记录原样归档到 `docs/operations/status-history-archive.md`
   （只加页眉说明）；`STATUS.md` 重写为当前状态 + 待办 + 延期项（约 40 行）。
5. **日志脱敏进 CI**：修掉一处真实泄露点——`apps/api/scripts/repair-xianyu-system-messages.mjs`
   曾把买家消息全文（`bodyText`）打印到 stdout，现只记 `bodyTextLength` 与外部引用、状态。
   其余 `body_text` 命中均为正常业务读写（SQL 查询、store 映射、模型 prompt、管理员 UI 返回），
   逐个确认后未改动。新增 `scripts/log-redaction-scan.mjs`（日志调用中出现 `bodyText` /
   `body_text` / `inboundMessagePreview` 即失败；多行日志调用按括号配对合并判断；`*test*`
   文件因含 fixture 字符串而排除）与 `scripts/log-redaction-scan.test.mjs`（5/5 通过），
   接入 `pr-checks.yml`（`npm run test:stage8`）。
   已复核非泄露：`app.ts:556` 的 MTOP 外部失败日志只记错误文本前 160 字符，不是消息正文。
6. **P2 清理（低风险）**：
   - `test:auto-listing-m1`（16/16）、`test:auto-listing-m2`（17/17）、`test:stage7`（27/27）
     已接进 `apps/api/package.json` 主 `test` 脚本末尾（阶段 7 文档 N-4 的缺口关闭）；
     三组测试均为纯单测、无 PG/Chrome 依赖，接线安全，已实跑通过。
   - 死代码扫查：`XIANYU_CREDENTIAL_REFRESH_INTERVAL_MS` 确认全仓零引用（仅 `.env.example` 的
     “已废弃、忽略”注释，保留作提醒）；阶段 5–7 新模块无 TODO/FIXME；无空文件；迁移无重号。
     未发现可安全删除的死代码——按任务要求不做大重构：不拆 `store-postgres.ts` / `app.ts`，
     不删 `SellerAgent/`，不引入 Playwright，不修滑块求解器。
   - 工作区登记：`docs/agent-worktree-registry.md` 增加阶段 8 一行
     （分支 `feat/stage8-wrapup-p2-cleanup`，worktree `~/workspace/fishagent-audit-stage8`）。
7. **本报告**：`docs/operations/final-verification-stage8.md`（即本文件）。

## 4. 未完成项（必须写清，不许谎称通过）

### 4.1 M3 门禁状态（D-14）——四项全部未满足，开关保持默认关闭

| 门禁项 | 要求 | 状态（2026-12-26） |
|---|---|---|
| 观察期 ≥ 14 天 | M1+M2 合并进 main 后跑满 14 天 | ❌ 未满足。观察期自 2026-12-26 起算，**最早满期 2027-01-09**；今天是第 0 天 |
| 人工确认发布 ≥ 20 件 | 至少 20 件经人工确认的发布 | ❌ 未满足。M1+M2 刚合并，尚无人工确认发布计数（口径：`listing_publish_idempotency` 表中 `status='completed'` 且经人工确认流程的发布） |
| 成功率 ≥ 90% | 发布成功率 ≥ 90% | ❌ 未满足。无运行数据，无法计算 |
| 零核查事件 | 观察期内无账号核查 / 限流事件 | ❌ 未满足。无观察记录（零事件必须是在 14 天观察期内实际观测到的零，不是“没跑所以没事件”） |

**结论：四项全未满足，无人自动上架开关保持默认关闭。本阶段没有打开它，也没有实现自动发布本身。**
M3 的开启条件是四项全部满足后另行决策，不在本阶段、不在本分支。

### 4.2 方案 B 观察期未满（D-18）

定时比对 Worker 已上线为“仅打标、不隐藏”：本地有、远端无的会话只打标（`missing_since` /
`missing_count`，前端琥珀色徽标「远端缺失×N」），达到 3 次缺失 + 24h 宽限期只计入
`wouldDelete`，不软删除、不隐藏。部署起 7 天观察期内每天抽查 ≥ 5 个打标会话，7 天零误标后
才另行决策是否开自动隐藏；误标 > 0 则先修比对逻辑。**观察期尚未开始**（待部署后起算）。

### 4.3 方案 C 未实现（D-18）

撤回推送验证 spike 结论：沙箱无法验证，方案 C 不实现（`docs/operations/recall-spike-stage7.md`）。
代码层面已验证推送解析器没有任何撤回/删除操作类型的识别路径；硬造分支会把正常消息误删。
真机 + 抓包验证步骤与通过/不通过判定标准在 spike 文档 §2–§3。当前兜底是方案 B 的消息级
比对（每天一次，最坏发现延迟 24h + 一轮）。

### 4.4 真实环境验收全部待她侧做

以下在任何阶段均未在真实环境执行过（本机无真实 PostgreSQL / Chrome / Docker / 真实闲鱼账号），
本报告不把沙箱结果当作这些项的通过证据：

- 真实 PostgreSQL 上重放迁移 084–089（含 088 幂等键的真实并发 claim：一胜出、一得 `in_progress`）；
- Chrome E2E（含自动上架四步向导真机点击、会话远端缺失徽标的视觉确认）；
- Docker / Compose 启动（含本次改动的 `compose.prod.yml` 配置检查——本机无 Docker CLI，
  `docker compose config` 未跑）；
- 真实闲鱼发布 ≥ 3 件端到端（生成 → 确认 → 发布 → 闲鱼 App 可见）；
- 真机 + 抓包验证撤回推送（§4.3）；
- 下架 MTOP、搜索 MTOP 的真实存在性（spike 均未验证，功能已按降级交付）。

### 4.5 生产密钥盘点与强拒版第二步（D-01）

生产是否已跑默认密钥、生产库里 077 是否已应用、生产上已有多少默认密钥密文——本文不知道，
阶段 1 的双读版上线前必须先盘点生产现状。双读版审计确认“零默认密钥密文残留”后，才发强拒版。
在此之前，`CREDENTIAL_LEGACY_FALLBACK_ENABLED` 保持默认开启。

### 4.6 已知基线红

PR #12 的 CI 只红在 6 个真实 Chrome verification 测试，与阶段 7 无关，是基线红。
本阶段新增的 CI 步骤（`test:stage8`）在沙箱内通过，但 GitHub Actions 上的全量结果待 PR 建好后看。

## 5. 明确延期不做的项（OVERALL_PLAN §1.9 + 相关决策）

| 项 | 决定 | 状态确认 |
|---|---|---|
| 角色管理页（P1-5） | 延期，本规划不做 | ❌ 未做（admin/user 两档不变） |
| 邮件/webhook 通知（P1-6） | 延期，本规划不做 | ❌ 未做（站内通知已有） |
| 多 SKU 发布 | 延期，见 D-09 | ❌ 未做（发布仍强制单 SKU；SKU 只做管理） |
| 超大文件拆分（P2-1） | 延期；只立规矩：新代码不许继续往 `app.ts` / `store-postgres.ts` 里堆 | ❌ 未拆分；阶段 5–7 的新功能均用独立模块文件（`auto-listing.ts`、`publish-idempotency.ts`、`conversation-sync-worker.ts`、`message-retention.ts`） |
| `SellerAgent/` 处理（P2-2） | 只加归档说明，不删除、不迁移 | ✅ 已做（本分支 §3.3） |
| 滑块自动求解通过率（P0-5） | 本规划不立项修，只立一条：继续 fail-closed，不许为通过率放宽验证 | ❌ 未修（fail-closed 保持） |
| P1-7 会话预检、P1-8 Owner RPC mTLS | 延期 | ❌ 未做（D-03 的 fail-closed 兜底在） |
| 高风险图片复用开关（D-12） | 默认关闭，本规划不安排开启/测试/文档引导 | ❌ 未开启 |
| 本地 ComfyUI 做生图主力（D-11） | 延期 | ❌ 未接（云端图模型为主力） |
| M3 无人自动发布本身（D-14） | 门禁满足前不实现、不开启 | ❌ 未实现、未开启（§4.1） |
| 方案 C 撤回推送（D-18） | spike 通过才接 | ❌ 未实现（§4.3） |
| 下架真接口（D-08） | spike 通过才接 | ❌ 未接通（spike 未验证，本地归档降级） |
| 参考检索搜索接口（D-13） | spike 通过才接 | ❌ 未接通（手动粘贴降级） |

## 6. 阶段 8 验证记录

- `npm run test:stage8`（新门禁三组）：日志脱敏 5/5、`.env.example` 覆盖 2/2（含别名规则断言）、
  prod compose 配置 1/1——**全部通过**。
- `npm run test:auto-listing-m1` 16/16、`test:auto-listing-m2` 17/17、`test:stage7` 27/27——**全部通过**。
- `node scripts/log-redaction-scan.mjs`：通过（0 违规）。
- Typecheck 与构建：见验证日志（`verify-logs/`，文件名带 stage8）。
- **API 全量测试未跑完**：`npm --workspace apps/api run test` 在本机跑到一半后 12 分钟以上
  无进展（0% CPU，日志无新增）而被中止，不谎称通过。已完成部分零失败；佐证：同一目录下
  2026-12-25 的全量 API 日志（`test-api-nopds.log`，上游同步工作）结尾即为 `fail 29`，
  说明全量套件在本机此前已不是全绿。本阶段未改任何 API 业务代码（仅 repair 脚本的日志输出
  与 `package.json` 脚本尾部追加），三组阶段测试已各自实跑通过。
  `git diff --check` 通过；`pr-checks.yml` YAML 校验通过；新增脚本 `node --check` 通过。
- **未执行**：真实 PostgreSQL、Chrome E2E、Docker/Compose、真实闲鱼发布（本机无对应环境；
  与此前各阶段相同，列入 §4.4，不谎称通过）。

## 7. 回滚

本分支改动均为配置、文档与测试门禁加一处 repair 脚本的日志输出变更，无数据库迁移、
无 API 行为变更、无前端改动。回滚即 revert 本分支提交。`SellerAgent/` 与历史归档文件
只增不删，不可逆操作为零。
