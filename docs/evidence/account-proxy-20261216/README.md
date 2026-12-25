# 账号网络代理交付核验（2026-12-16）

## 用户行为与模块边界

从 `/accounts` 指定账号进入 `/settings?tab=proxy&accountId=...`，配置自定义代理或 Tailscale 出口、测试连通性、保存配置并刷新，账号列表显示该账号的代理状态。聊天页 `/messages` 同时交付用户要求的角色筛选和标签样式，SelectField 修正重复触发下拉的问题。

前端由 AccountProxyPanel、proxy-controller、proxy-api 负责表单、状态和 HTTP 边界；后端由 AccountProxyService 管理权限、配置、加密和连通性测试，TransportManager/Chromium bridge 负责传输，Store 和 078/079 迁移负责持久化，独立 tailscale-gateway 管理各账号守护进程和 SOCKS 路由。AI、对象存储和内部 RPC 不使用账号代理。

## 本轮修复

- 网关任务失败不再产生未处理的队列 Promise 拒绝，后续任务可继续执行。
- 启动时不根据 manifest 提前开放代理；切换出口失败或未确认时阻断新连接。
- 每个网关连接同时校验账号和预期出口，错误出口或其他账号无法复用该路由。
- CLI 错误不包含 Auth Key；守护进程启动失败有错误监听。
- 原生验证测试夹具补齐代理存储依赖，继续检验异步取消后不得泄露签名 URL。
- 代理 Chrome 测试使用独立 PostgreSQL 库，断言密文、刷新后配置和页面状态；纳入根目录验证入口。
- 聊天布局断言检查实际右对齐几何位置，避免依赖 Chrome 的 CSS 计算值别名。

## 已执行验证

- 网关本机与 Docker Linux：均 8/8；修复前失败证据保留在本地 `artifacts/proxy-finish/manager-before.log`。
- 代理策略/HTTP/WebSocket/Chromium bridge/API：4/4；真实 PostgreSQL：1/1。
- Chrome CDP 代理路径：登录 → 账号入口 → 测试 → 保存 → PostgreSQL 密文 → 刷新 → 账号列表，通过。出口为本地合成探测值，不代表生产手机出口。
- Web 单测：116 个文件、601 项通过；API/Web 类型检查、构建通过。
- 发布/Compose/依赖配置测试：12/12；Compose 配置检查通过；网关镜像构建及容器内测试通过。
- Chrome 主流程、聊天消息与卡券流程分别执行通过。聊天流程曾遇到 CSS 计算值差异和断线期间的时序失败；保留失败日志，最终根命令结果以本记录末尾为准。

## 页面、状态与截图

设计输入为现有正式控制台、账号/设置/聊天组件及仓库 `xianyu-admin-design-style/assets/design-tokens.json`。新增界面复用共享表单、按钮和既有颜色/字体变量；截图不是新原型或独立页面。桌面为 1440×900，移动为 390×844。截图均来自隔离测试，包含合成账号、文本和文档示例 IP，不含真实凭证或业务正文。

| 页面/状态 | 截图 | 核验范围 |
| --- | --- | --- |
| 设置/自定义代理已保存 | [桌面](screenshots/desktop.png)、[移动](screenshots/mobile.png) | 密码留空、已启用状态、表单布局 |
| 设置/Tailscale 草稿且网关未配置 | [桌面](screenshots/tailscale-desktop.png) | 错误提示、Auth Key 空输入、禁用操作；顶部仍表示已保存的自定义代理状态 |
| 账号列表/单账号启用代理 | [桌面](screenshots/accounts-desktop.png) | 代理徽标和入口不串账号 |
| 聊天/角色筛选、标签 | [桌面](screenshots/chat-desktop.png)、[移动](screenshots/chat-mobile.png) | 筛选按钮、身份标签、消息布局 |

逐项观察：桌面表单复用控制台样式，移动表单双列转单列；账号表格保留横向滚动；聊天移动导航与标题仍存在空间紧张。没有覆盖全部 loading/empty/error/forbidden/submitting 状态的截图，也没有独立视觉复核，因此视觉门禁为**部分验证**，不能声称高保真全量验收完成。

## 外部验收与回滚边界

未登录服务器、未操作真实账号、未再次执行真实手机出口验收、未部署或合并。前任登记中的真机 IP 与历史通过记录仅保留追溯，不作为本轮重新验证结果。迁移、同版本服务发布和回滚步骤见运维指南。

## 最终根验证

`npm run verify` 最终整轮通过：类型检查、API/Web 测试、代理专项（网关/PG/Chrome）、构建、Chrome 主流程/聊天/卡券、Compose 配置与差异检查。聊天断网夹具同时阻断 HTTP 消息补回与 WebSocket，避免轮询导致断线断言竞态，消息数量和去重断言保持不变。IM 网关另行 19/19 通过。GitGuardian 最初命中的两个固定测试散列已改为运行时随机值，相关代理 4/4 和 PG 1/1 复验通过。所有原始日志仅保留在本地 `artifacts/proxy-finish/`；按用户要求附上六张正式审阅截图。
