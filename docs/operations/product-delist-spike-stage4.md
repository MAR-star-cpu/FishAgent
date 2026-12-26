# 下架接口 spike（阶段 4，D-08）

日期：2026-12-25。结论：**未接通真实下架接口**。阶段 4 只交付本地归档 + 应用内下架指引（详情面板的下架说明），不造假下架。

## 为什么没接

下架是写操作，一旦接错接口会真的动线上商品。核实 MTOP 接口是否存在，需要在有真实闲鱼登录态的本机上，用本仓库的 MTOP 客户端（同一会话、同一签名）实际调用并看返回。本次 spike 只能做公开资料核查，没有真实账号会话、没有 Chrome E2E，无法完成这一步。按 D-08：存在才接，不存在只做本地归档；**未验证 = 不存在**，不硬造。

## 候选接口（公开资料，未经真机验证）

### 候选 1：`com.taobao.idle.item.delete` v1.1

- 来源：xianyu-operations skill（称 2026-09 已对 live response 验证过，源自 fancyboi999/goofish-cli）与 goofish-cli 的 `item delete` 命令。
- 调用形态（据上述资料）：data `{"itemId": "<id>"}`，spm `a21ybx.item.0.0`。
- 资料描述为“下架/删除商品”，但**未确认**到底是真删除还是仅下架、是否可恢复、下架后商品去哪。
- 风险：若语义是真删除，误调会丢商品；必须先在测试商品上验证。

### 候选 2：`mtop.taobao.idle.item.downshelf`

- 来源：GitHub 上 yuanweizhang94-crypto/XIANYU 的 CHG-0019 提案，称官方 Web 端 bundle `idle-pc/xy-site/0.0.172/js/p_item-index.js` 里商品页的“下架”控件调的就是这个接口。
- 请求体结构未知，未见可复现的调用示例。

### 已排除：`mtop.alibaba.idle.seller.pc.item.batch.offline`

- PC 卖家端批量下架接口，普通账号调它会被拒绝（`FAIL_BIZ_IDLE_USER_UNAUTHORIZED`，seller.goofish.com 跳 `#/no-permission`）。不是本仓库普通账号会话能用的接口。

## 真机验证怎么做（留给后续）

1. 在已登录闲鱼的本机 Chrome 会话下，用本仓库 MTOP 客户端对一个**测试商品**依次试候选 1、候选 2。
2. 每次调用后在闲鱼 App 里核对商品状态：是在售、下架（可恢复上架）、还是已删除（不可恢复）。
3. 只把验证通过的那个接进 `ProductService`（下架成功后本地状态置为 `archived`，并记审计事件 `product.delisted`）；验证失败的候选写进本文档，标注“已验证不存在/不可用”，不要静默删掉记录。
4. 下架是不可逆风险操作：前端必须二次确认，并明确告诉用户这是闲鱼侧下架、本地归档只是隐藏。
