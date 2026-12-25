# PR14：商品/卡券纯 Switch、原主开关联动与错误 Toast（2026-12-17）

本记录描述最终交付范围，取代此前 PR14 review/冲突记录中“账号默认关闭、账号开启时间门槛、设置页新增提示”的行为说明。历史记录保留原提交时事实。

## 最终行为

- 基线 `origin/main@04f568f0`，在原 PR 分支追加一个修正提交，不合并或部署。
- 主开关的 `auto-reply-agent-settings.ts`、设置页 API/组件/CSS/测试与主线零差异；默认值、环境变量、版本锁和保存逻辑均恢复原样。删除账号级 `enabledAt` 字段及 `AUTO_REPLY_BEFORE_ENABLE` 新策略。入口新增检查只针对商品，不增加账号级排队限制。
- `/products` 新增商品级 Switch，使用 shared/ui/Switch 共享组件，集中复用商品自动化的38×22蓝色规则，去掉列内重复“开启/关闭”文字；使用 button/role=switch/aria-checked，支持鼠标和空格键。
- 主关时商品开关不能绕过全局禁用；主开且商品关时只拦截对应商品；两个开关均开仍需满足原有系统用户、卖家角色、消息时效、人工接管及发送策略。两个开关的配置不互相改写，商品同步也不覆盖商品偏好。
- 商品自己的开启时间继续保护该商品关闭期间的消息；不对账号主开关增加开启时间限制。生成、分段发送、IM 等待及 outbox 恢复保留商品准入检查。
- 按用户追加要求，卡券表头改为“启用状态”，移除 Switch 旁的“启用/未启用”可见文字，与商品页共用 shared/ui/Switch 蓝色38×22样式，删除旧绿色样式，保留角色/状态说明；真实 API/PostgreSQL 验证暂停、键盘重新启用、刷新回读及关闭批次不可切换。
- API 保存错误接入现有 `useErrorToast` → `ToastProvider`，移除商品列表顶部重复错误文本；失败保留服务器原状态，关闭 Toast 后可重试，成功和卸载清理陈旧反馈。现有弹窗字段错误仍保留上下文。
- 截图复核暴露加载时的重复渲染：空数据阶段每次创建新的空数组，触发自动化汇总 effect 再次 setState。对 products 使用稳定的 useMemo 结果；浏览器验收延迟真实列表请求 250ms，检查 React console.error 和未捕获异常均为空。

## 用户截图中接口错误的定位

旧图“保存失败，请重试（隔离测试）”确实对应 HTTP 503，但它是 `apps/api/scripts/pr14-ui-evidence.mjs` 在隔离 app 实例主动注入的 `EVIDENCE_SAVE_FAILED`，用于证明失败时不会把开关显示为已成功开启。正式 API 源码没有该错误分支，生产入口不会导入该测试脚本。

原商品页直接将 `controller.mutation.error.message` 渲染为页内文本，因此没有出现通用 Toast。新验收从真实 PATCH 响应确认状态和错误码，检查只有一个通用错误 Toast、页内旧错误区域不存在、数据库和 Switch 保持关闭；随后通过键盘重试，验证数据库成功更新及刷新后的开启状态和无陈旧提示。

## 证据与验证

28 张桌面/移动截图、主线视觉基线、设计 token 映射、状态矩阵、逐项视觉变化和复现说明见 [完整 UI 证据](../evidence/pr14-auto-reply-20261217/README.md)。截图按用户明确要求纳入提交，均为合成账号和商品。

| 验证 | 结果 |
| --- | --- |
| 主/商品四种组合、配置独立、商品重开时间与同步 | 回归通过 |
| 自动回复专项 | 260/260，通过且无跳过 |
| PostgreSQL 自动回复重启回读和消息毫秒精度 | 通过 |
| Chrome/CDP → 正式 React → 真实 API → 隔离 PostgreSQL → 刷新 DOM | 双视口通过；含 HTTP 503、Toast、保存回读、空格键、失败重试及配置不互改；runtimeErrors=[] |
| 共享 Switch/商品/卡券组件 | 3 文件/14 项通过；两页使用同一组件，启用状态表头及无可见文案断言通过 |
| 商品页专项 Chrome E2E | 通过：账号上下文、同步、本地刷新、草稿创建/详情/编辑/回读、切换账号 |
| 根目录 `npm run verify` | 最终共享 Switch 版本串行完整执行，退出码 0：API 603、Web 117 文件/606 项、代理配置 12/代理 4/PG 1、全部 smoke、双端类型/构建、代理/账号/消息/卡券 Chrome E2E、Compose 3 项及 diff 检查通过；无跳过 |

卡券旧 E2E 仍要求行内出现“未启用/启用”，去掉可见文字后按旧断言失败。现按新契约同时检查 aria-checked、无障碍状态文字、按钮可操作和可见文案为空，保留真实点击及持久化链路；没有跳过该测试。

使用 Node 24.12.0、npm 11.6.2、单一根锁文件依赖、临时 PostgreSQL 17/Redis 7 和随机回环端口，未接运营数据库或真实闲鱼账号。首次最终全量执行中，既有 verification-safe-region 的 original 3s infinite NC shimmer 用例出现一次 VERIFICATION_FRAME_STALE_DOM_ATTRIBUTE_SPM_ANCHOR_ID_HANDLE_GUARD_UNARMED；该测试和 verification-remote-browser 源码相对主线零差异。单独复核 1/1 通过，停止并行 Chrome 采集后重新执行完整 verify，未修改该用例或安全围栏。完整日志留在本机临时目录，正式证据不包含凭证或真实业务资料。

## 边界与回滚

真实闲鱼扫码、平台挑战和实际买家外发不属于本次验收；浏览器使用隔离 profile。未获得第二位独立人员高保真签署，未补齐整个应用的全部页面视觉状态，不能宣称整个应用高保真验收完成。本轮没有改变 Planner/contract/strict Runtime/provider wire/adapter instruction parser/replay 的计划语义；保留此前删除 Skill prompt 固定工具名与固定顺序的 review 修复。

主开关没有迁移或运行文件改写。回滚通过后续 PR 回退应用，保留商品扩展列和已保存选择；旧版可能不执行商品开关，恢复自动回复前应明确核查。没有直接推送 main、合并 PR 或部署。
