# 商品热点分析（部分验证）

入口为 /products 商品管理的热点分析。HotProductsPanel 调用 GET /api/v1/products/hot，按登录用户和必填 accountId 复用商品目录权限。limit 为 1 至 50，页面取 10。未授权返回 403，参数错误返回 422。无需迁移，回退应用即可停用。

## 数据说明

- source=shop 按 categoryCode 筛选，逐页读取所有已发布商品。数据为本地最近保存的详情快照。至少一项互动指标有效才入榜。按想要降序，浏览量破同分。收藏依次取 collectCount、favoriteCount、interactFavoriteCount。已售仅认原始单品 soldCnt，防止卖家总销量混入。
- source=market 需 keyword，采用关键词品类搜索，每次主动查询请求首屏 30 条。沿用已有 MTOP 客户端的超时和会话处理，无定时抓取。按商品 ID 去重并排除识别到的当前卖家及已发布商品。仅有想要数据的样本参与排名。平台要求验证时返回 409，失败或结构不兼容返回 502，未返回原始卡片或凭证。搜索协议参考 [公开实现](https://github.com/SearchT-zy/xianyu-search)，未经真实闲鱼账号验收。
- 两榜独立。挂牌价中位数统计有价格的样本，合计仅计算已知值。没有历史增量，不推断成交额。

## 本地验证

Node 24.12 下运行 npm run typecheck、npm run build、npm --workspace apps/web test -- src/features/products src/app（96 项），隔离 PostgreSQL 17 上运行 node --import tsx --test apps/api/scripts/hot-product-analysis.test.ts（3 项）。测试包含越权、缺失值、店铺过滤、重复卡片及结构异常。
设置 INVITE_TEST_DATABASE_URL 指向可创建测试库的隔离实例，CHROME_PATH 指向浏览器，运行 node --import tsx apps/web/scripts/e2e-hot-products.mjs。Edge 159 CDP 实测 /products、分类切换、市场查询和返回，使用真实 API、持久化测试商品及模拟市场响应。1440×900 和 390×844 截图存于本地 artifacts/hot-products-e2e。采用现有商品页颜色和按钮，窄屏指标换行。正式 Chrome 缺失，完整视觉基线、独立审核、真实市场返回与全量 verify 尚未验证。
