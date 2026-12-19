# 热点商品趋势与竞品监控（2026-12-19）

## 范围

在已有「我的店铺 / 闲鱼市场」双榜上增加近 7 天趋势、涨幅榜、竞品价格监控和爆款微信提醒。入口仍是 `/products` 的「热点分析」。

## 口径

- `products.hot_samples` 保留 7 个北京时间日期。重复日期按 `observed` 保留最后一次有效值，缺失日期显示空白。店铺样本使用商品详情成功持久化时的 `wantCount` 和价格。单品已售只认详情原始 `itemDO.soldCnt`，避免卖家累计销量污染。
- 涨幅榜比较同一商品的窗口最早和最近有效想要人数。展示新增人数和增长率，起点为 0 时增长率显示 `—`。排序可切换。
- 竞品监控以商品 ID 为键。价格监控有固定基线，不能因为监控开启前价格变化而漏报。品类监控比较同一关键词返回的商品 ID，首次检查仅建基线。
- 每个监控 6 小时检查一次。账号必须 connected 且最近 15 秒有心跳。每天同一监控最多一条微信通知。撤销监控会取消尚未发送的对应任务。

## API

- `GET /api/v1/products/hot` 增加 `trend` 字段，并按 accountId 隔离。
- `GET/POST /api/v1/products/hot/watches?accountId=<uuid>` 读取或保存监控。POST 使用 `kind=market|price`、`topic`、`action=save|remove`、可选 threshold。微信未启用时拒绝设置提醒阈值。

## 验证

Node 24.12 下类型检查、构建、Web 商品/设置/App 测试 125 项通过。隔离 PostgreSQL 上热点、通知、支付和风险测试共 21 项通过。Edge 159 CDP 真实 API、PostgreSQL、桌面和移动视口通过，包括趋势缺口、涨幅排序、监控添加和停止。市场响应仍为模拟数据，未验证真实闲鱼搜索返回和真实 PushPlus 送达。正式 Chrome、独立视觉基线和全量 verify 未执行。
