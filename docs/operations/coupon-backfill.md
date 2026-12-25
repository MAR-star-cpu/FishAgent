# 卡密核销回填（阶段 3，D-06）

阶段 3 之前，`commitCouponReservation` 是把条目放回 `available`，只把预留
记录标 `committed`。于是历史上已经发出过的码至今仍是 `available`，可以
被再次预留。阶段 3 把 commit 改为核销（`consumed`），这份回填负责修历史
数据。

## 先盘点，再回填

```bash
# 1. 只读盘点：三类数（不写库）
DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-inventory.mjs
# 2. 回填 dry-run：只输出计划，不写库（默认就是 dry-run）
DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-consume.mjs
# 3. 人工看过 dry-run 结果，确认无误后才真正执行
DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-consume.mjs --execute
```

`--batch-id=<uuid>` 可以把盘点或回填限定到单个批次；`--json` 输出 JSON。

## 回填规则（D-06 定死）

| 情况 | 处理 |
|---|---|
| 已 `committed` 预留关联、现仍 `available` 的条目 | 置 `consumed`，`consumed_at` 取该预留的 `finalized_at`，并写 `consumed_by_reservation_id` / `consumed_by_order_no` |
| `purpose='image'` 的批次 | 跳过核销，改为 `reusable=true`（图片是共享内容，不是次性码，保住现有行为） |
| 已 `released` / `expired` 预留关联的条目 | 不动（本来就没发出去） |
| 无任何预留记录的 `available` 条目 | 不动（未动用的库存） |
| 已是 `reusable` 的批次 | 跳过（之前已处理过） |

回填是幂等的：重跑一次找不到候选条目（已核销的条目不再是候选，
已标可复用的批次再次标记是 no-op）。

## 审计

正式执行时，每个有核销的批次写一条 `coupon.backfill.consumed` 审计
（批次维度汇总），每个标为可复用的批次写一条
`coupon.backfill.reusable`，最后写一条 `coupon.backfill.completed`
（整轮汇总，`target_ref='coupon-backfill'`，`request_id` /
`trace_id` 为 `coupon-backfill:<runId>`）。回填后按批次查审计即可
复核。

## 回滚

误核销的条目按审计记录逐条恢复：把该条目置回 `available` 并清空
`consumed_at` / `consumed_by_*`（不要直接改库改回而不留记录——
恢复本身也应写一条审计）。回填前建议先对 `coupons.coupon_items`
与 `coupons.coupon_batches` 做一次全表备份。

## 逻辑测试

计数与分类规则不依赖数据库，见
`apps/api/scripts/coupon-backfill.test.mjs`：

```bash
npm --workspace apps/api run test:coupon-backfill
```
