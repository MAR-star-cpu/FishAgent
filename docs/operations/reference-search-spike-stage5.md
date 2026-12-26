# 参考检索 spike（阶段 5 M1，D-13）

日期：2026-12-26。结论：**无可验证的闲鱼搜索入口，M1 按 D-13 降级为手动粘贴链接 + 手动参考价**，不阻塞主流程。

## 仓库现状（已核实）

- `apps/api/src/xianyu-mtop.ts` 里没有任何搜索 MTOP；`xianyu-product-mapper.ts` 只解析**自己店铺**的商品列表页；`auto-reply-product-search.ts` 只做**本地库**关键词匹配（AUTO_LISTING_DESIGN §1.5 的结论属实）。
- 仓库没有引入 Playwright（AGENTS.md 明文禁用），也没有可用的已登录闲鱼浏览器会话。

## 候选路线核查（公开资料，未经真机验证）

### 候选 1：闲鱼 Web 搜索页 DOM 解析

- 来源：xianyu-operations skill 的 `mtop-apis.md`（称 2026-09 对 live response 验证过）：“Search is deliberately not an mtop call. The web app renders `https://www.goofish.com/search?q=<urlencoded>` and the cards are read from the DOM.”
- 实测（2026-12-26，未登录文本抓取）：`https://www.goofish.com/search?q=索尼%20WH-1000XM5` 只返回页面标题与站点 Logo，**没有任何商品卡片内容**。未登录状态下搜索页不返回结果；登录态 + 真实浏览器才可能读到 DOM。
- 结论：本机无已登录闲鱼的 Chrome 会话，无法验证；且该路线依赖页面 DOM 选择器（内部类名，随时漂移），不是稳定接口。

### 候选 2：`mtop.taobao.idlemtopsearch.pc.search`（浏览器内拦截）

- 来源：dikoweii/xianyu-auto-reply-1 的 `XianyuSearcher`（DeepWiki 记录）：通过 Playwright 拦截 `h5api.m.goofish.com/h5/mtop.taobao.idlemtopsearch.pc.search` 的响应拿结构化数据。
- 结论：同样需要已登录浏览器上下文 + Playwright（仓库禁用），且是**逆向拦截**而非公开接口；本机无法验证。另有 goofish-mcp-server（Playwright + `window.lib.mtop.request`）也是同一前提。

### 候选 3：宿主机直接调搜索 MTOP

- 来源：同一份 `mtop-apis.md` 明确警告：宿主机 HTTP 客户端调签名读接口“works, then a dozen calls later risk control lands”，同一调用在页面内 12/12 通过、宿主机第 12 次即 `RGV587`。
- 结论：即使拼出签名直接调，风控成本高、且搜索接口的请求体结构未经本仓库验证。**不采纳**：一次 RGV587 就可能连带影响该账号的发布链路。

### 候选 4：第三方搜索服务 / CLI

- 如 `@microck/xianyu-cli`（Go 二进制，需扫码登录或导入 Cookie）等第三方工具：需要把账号会话交给仓库外的第三方程序，且不在本仓库的审计与限流体系内。**不采纳**。

## 降级方案（D-13，按设计执行）

M1 的参考检索改为**手动**：

- 草稿生成表单里可粘贴 1–3 条类似商品链接（`https://www.goofish.com/item?id=…`，解析出 itemId 存档）+ 手填参考价（分）。
- `POST /api/v1/products/auto-listing/:draftId/reference-search` 接受这组手动输入，写入草稿的 `reference_summary`（`{source:'manual', links, itemIds, referencePriceMinor, medianMinor, count, capturedAt}`），只读展示，不含他人原图。
- 定价偏离检查（±30% 警告 / ±50% 硬拦）以手动参考价的中位数为准；没填参考价时跳过偏离检查，草稿页显式提示“未填参考价，定价无对照”。
- 参考面板只展示文本摘要；`source='reference'` 的图片行**不存在于 M1**（没有任何参考图入库），发布硬拦截仍按设计实现：publish 时若请求的图片里混入 `source='reference'`，后端 409 拒绝。

## 以后能升级的条件（留给 M2/M3，不在本阶段做）

1. 在已登录闲鱼的本机 Chrome 会话下，用本仓库的 MTOP 客户端（同一会话、同一签名）在页面内调一次候选 2 的搜索接口，确认返回结构与触发验证的频率；
2. 或等上游/官方出现稳定搜索入口。
3. 升级时只改参考检索的 provider 实现：`reference_summary` 的结构与定价偏离检查不变，草稿页的手动输入保留为回退。
