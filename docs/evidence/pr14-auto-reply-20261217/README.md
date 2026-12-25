# PR14 商品开关与主开关联动验收（2026-12-17）

按用户最新要求审查整个 PR，相对主线 `04f568f0`：只新增商品级开关。主开关设置服务、默认值、设置页、保存和环境变量逻辑保持主线原样。此前 PR 的默认关闭、账号开启时间门槛和设置页提示已撤回。本记录取代旧 review/冲突记录中的对应行为说明。

## 用户行为与边界

正式 `/products` 的 ProductTable → controller/API adapter → 既有 `PATCH /api/v1/products/:id` → ProductService → PostgreSQL，使用账号作用域、版本锁、幂等键和审计。080/081 迁移增加商品列，同步不覆盖运营者选择。

| 主开关 | 商品开关 | 自动回复结果 |
| --- | --- | --- |
| 关 | 关或开 | 拦截，主开关具有否决权 |
| 开 | 关 | 拦截该商品 |
| 开 | 开 | 通过开关检查，仍执行原有身份、角色、时效和发送策略 |

两个开关独立保存：关闭主开关不覆盖商品偏好；开启商品不隐式开启主开关。商品自己的再次开启时间只用于该商品，不对账号配置增加时间门槛。人工发送沿用原逻辑。入口、生成前、每段发送、IM 连接等待后和 outbox 恢复均检查商品准入。

## 设计输入与视口

- 比较输入：基线前端 `origin/main@04f568f0` 与本 PR 正式 `apps/web`，共用最终 API 和隔离 PostgreSQL 夹具。基线截图只证明视觉差异，不证明旧后端行为。
- 设计来源：仓库 `SellerAgent`、`xianyu-admin-design-style/assets/design-tokens.json` 和主线正式商品页。没有运行原型代替业务实现。
- Chrome/CDP 固定 1440×900、390×844，deviceScaleFactor=1。临时 profile 仅用于隔离测试，不作为真实闲鱼登录态证据。
- 商品与卡券共同使用 `shared/ui/Switch`，统一复用商品自动化纯开关样式：38×22 轨道、16px 圆形滑块、`--link` 启用色及原禁用状态；列中不重复显示“开启/关闭”，由 aria-checked 提供无障碍状态；样式集中在 shared/ui/switch.css。表格沿用原 `--border`、14px 字号、1.6 行高、10/12px 栅格间距及原按钮和圆角。没有新增配色、字体或设计体系。
- 新增“自动回复”列 88px，其余列分配空间；移动端保留表内横向滚动，最小表宽 780→880px。聚焦截图滚到开关列，全景截图从左侧开始。

卡券页表头按用户要求由“状态”改为“启用状态”，与商品页共同使用 shared/ui/Switch，统一为图示 38×22 蓝色纯开关；删除旧 coupon-status-switch 绿色样式和可见状态文字，保留禁用行为及 aria-checked/aria-label，业务状态逻辑不变。

## 截图矩阵（28 张，按用户要求随提交保存）

| 路由/状态 | 桌面 | 移动 |
| --- | --- | --- |
| 基线商品页 | [基线](baseline/products-desktop-overview.png) | [基线](baseline/products-mobile-overview.png) |
| 最终商品页全景 | [全景](screenshots/products-desktop-overview.png) | [全景](screenshots/products-mobile-overview.png) |
| 商品开启 | [开启](screenshots/products-desktop-enabled.png) | [开启](screenshots/products-mobile-enabled.png) |
| 保存中，控件禁用 | [保存中](screenshots/products-desktop-saving.png) | [保存中](screenshots/products-mobile-saving.png) |
| 关闭成功，刷新回读 | [关闭](screenshots/products-desktop-disabled.png) | [关闭](screenshots/products-mobile-disabled.png) |
| 接口 503，通用错误 Toast，保留关闭 | [失败](screenshots/products-desktop-error.png) | [失败](screenshots/products-mobile-error.png) |
| 重试成功，刷新后保持开启且无错误 Toast | [恢复](screenshots/products-desktop-recovered.png) | [恢复](screenshots/products-mobile-recovered.png) |
| 主关、商品开，未反向开启主开关 | [独立配置](screenshots/products-desktop-master-off-product-on.png) | [独立配置](screenshots/products-mobile-master-off-product-on.png) |
| 基线设置页，主开关开启 | [基线](baseline/settings-desktop-original-enabled.png) | [基线](baseline/settings-mobile-original-enabled.png) |
| 最终设置页，主开关开启 | [原样](screenshots/settings-desktop-original-enabled.png) | [原样](screenshots/settings-mobile-original-enabled.png) |
| 最终设置页，主开关关闭 | [原逻辑](screenshots/settings-desktop-original-disabled.png) | [原逻辑](screenshots/settings-mobile-original-disabled.png) |

| 基线卡券 Switch，含文字 | [基线](baseline/coupons-desktop-switches.png) | [基线](baseline/coupons-mobile-switches.png) |
| 最终卡券纯 Switch，含开启/暂停/禁用 | [纯开关](screenshots/coupons-desktop-switches.png) | [纯开关](screenshots/coupons-mobile-switches.png) |
| 卡券切换暂停，刷新后保持 | [回读](screenshots/coupons-desktop-paused.png) | [回读](screenshots/coupons-mobile-paused.png) |

## 视觉复核与限制

采集后另行只读检查基线/实现 PNG 和整个 PR 的 Web diff：侧栏、标题、工具栏、按钮、分页的布局和颜色沿用主线；新增列和复用的 Switch 可见；移动端通过表内横向滚动访问开关；接口保存错误通过现有 useErrorToast/ToastProvider 统一展示，移除列表顶部重复错误文本；保存失败保留原状态，关闭提示后重试成功且刷新后无陈旧 Toast。创建时间因增加列而换行，长知识库仍按既有规则截断。

延迟列表请求 250ms 后，主线基线复现了加载时 Maximum update depth exceeded（见 baseline/result.json），最终实现 runtimeErrors=[]。稳定空列表引用后不再反复 setAutomationSummaries，这属于真实加载路径修复，不是隐藏 console。

设置功能源码与主线零差异，截图不再出现“默认关闭”等新增提示。账号、商品、正文均为合成夹具，无生产资料。本轮没有第二位独立人员评审，也未补全 loading/empty/forbidden 全页面状态矩阵或执行像素差阈值认证，因此不声称完成整个应用的高保真认证。已验证本 PR 新增控件及联动代表状态；既有未改页面的完整视觉验收不在本证据范围。

## 图片中“保存失败”的来源

用户标记的旧图来自本脚本故障注入：仅在失败态采集期间，将隔离 app 实例的 products.update 包装为抛出 ServiceError(503, EVIDENCE_SAVE_FAILED)。真实 PATCH 因此返回 HTTP 503，错误码和状态已通过 CDP 网络响应断言；该测试分支不在正式服务或构建产物中。旧图顶部文字由商品页直接渲染 controller.mutation.error 导致，未走通用 Toast，这一反馈方式已修正。新失败态截图显示右下角通用错误 Toast；正常、恢复截图无此提示。截图均使用合成数据，不代表生产接口失败。

## 复现

在回环地址启动临时 PostgreSQL 17，建立名为 `xianyu_password_login_test` 的测试入口库。将 `PASSWORD_LOGIN_TEST_DATABASE_URL` 指向该库，helper 会新建随机数据库、执行全部迁移，结束后销毁。不要使用运营数据库。

```powershell
node --import tsx apps/api/scripts/pr14-ui-evidence.mjs
# 基线：将 PR14_BASELINE_WEB_ROOT 指向上述主线独立 worktree/apps/web，再执行同一命令
```

[结构化结果](screenshots/result.json) 记录真实 React → API → PostgreSQL → 刷新 DOM 的保存、失败回滚、空格键切换、卡券 PostgreSQL 启停回读及配置不互改断言；正式实现必须没有 React console.error 或未捕获异常。全量测试和联动回归见 [本轮交付记录](../../operations/pr14-product-switch-scope-20261217.md)。
