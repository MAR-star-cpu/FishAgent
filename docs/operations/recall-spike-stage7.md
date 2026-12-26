# 撤回 Spike（阶段 7）—— 闲鱼是否会推送撤回信号

日期：2026-12-26（阶段 7，`feat/stage7-m3-prep-daplus-wrapup`）
结论：**本次无法在沙箱验证，方案 C（撤回推送处理）不实现。** 撤回兜底是方案 B 的消息级比对（每天一次），已在阶段 7 落地。

## 1. 代码层面验证（已做，沙箱内）

问题：`xianyu-im.ts` 的推送解析是否存在任何撤回 / 删除操作类型的识别路径？

答案：**不存在。** 证据（文件行号以阶段 7 worktree 为准）：

| 检查点 | 证据 |
|---|---|
| 全仓库 grep `recall` / `revoke` / `撤回` | `apps/api/src/xianyu-im.ts`、`xianyu-im-service.ts`、`domain.ts` 中**零命中**（仅 `revoked` 凭证状态与 `revokeInvite`/`revokeSession`/`revokeScope` 管理方法，与消息撤回无关） |
| `parsePushPayloadDetailed`（`apps/api/src/xianyu-im.ts:750`） | 只返回两种结果：新消息事件（`event`）或隔离（`quarantine`）。它从 `msg1['3']` / `extension.messageId` 取消息 ref、从 `msg1['5']` 取时间戳、从 `decodeContent(msg1)` 取正文——没有任何字段被读作“撤回 / 删除”操作类型 |
| `parseOperationPushPayload`（`apps/api/src/xianyu-im.ts:822`） | 新版 `operation.sessionInfo` 信封解析：只读 `sessionInfo` / `content` / `extensions` 里的会话、商品、图片信息；同样没有操作类型分支 |
| 唯一丢弃分支 | `contentType === 8` 的系统内容 → 隔离（`PUSH_SYSTEM_CONTENT_IGNORED`，`apps/api/src/xianyu-im.ts:837`）。系统内容被隔离，不是被识别为撤回 |
| `handleIncoming`（`apps/api/src/xianyu-im.ts:613–637`） | 只分发两种：已读回执（`parseReadReceiptPayload` → `kind: 'read'`）与新消息（`parsePushPayloadDetailed` → `dispatchEventWithRetry`）。没有第三种事件类型可接撤回 |

也就是说：即使网关真的下发了撤回推送，现有解析器也会把它当成一条普通新消息（或因缺字段而隔离），**绝不会**把它识别成撤回。硬造一个“撤回处理”分支，就是在猜一个从未见过的包格式——猜错会把正常消息误删，这是比不处理更坏的失败。

## 2. 真机 + 抓包验证步骤（未执行，需在真机做）

前置：已登录闲鱼的手机（买家号 A 与卖家号 B 各一，或 A 发消息给本账号的店铺号），一台能抓包的电脑（与手机同一局域网，Charles / mitmproxy，手机已装证书并信任），FishAgent 本地部署已连通同一账号（能看到实时推送日志）。

### 步骤 1：手机撤回一条消息

1. 手机 A 给账号 B 发一条文字消息，等 FishAgent 收到并入库（记下 `external_message_ref` 与入库时间）。
2. 手机 A 长按该消息 → 撤回。
3. 抓包：过滤网关域名（MTOP / IM 长连接），导出撤回操作前后 60 秒内的全部包；同时导出 FishAgent 的 `xianyu-im-listener` 日志（同一时间窗）。

### 步骤 2：手机删除一个会话

1. 手机 B 删除一个已有消息的会话（或清空聊天记录）。
2. 同上，导出 60 秒抓包与 FishAgent 日志。

### 步骤 3：对照

- 抓包里是否出现**与撤回/删除操作时间对得上**、且**载荷中带有可识别字段**的下行包（例如包含被撤回消息的 ref、或明确的操作类型/方法名）？
- FishAgent 日志里该时间窗是否收到对应推送（`dispatchEventWithRetry` / `emitQuarantine`）？收到的是什么？

## 3. 判定标准

| 结果 | 结论 |
|---|---|
| 通过：抓包中存在可识别的撤回推送（能稳定对应到被撤回消息的 ref，且在 3 次重复实验中都出现） | 方案 C 可实现：按该包格式在 `parsePushPayloadDetailed` / `parseOperationPushPayload` 增加撤回分支，`softDeleteMessagesNotIn(..., 'recalled')`，并补回归测试（真实包样本脱敏后进测试夹具） |
| 不通过：撤回后网关无任何下行包，或下行包无法与撤回操作对应（例如只是会话列表刷新、无 ref、无操作类型） | 方案 C 不实现：闲鱼不推送可识别的撤回信号，撤回只能靠方案 B 的消息级比对兜底；结论写进本文件，不再重测 |
| 部分：有下行包但字段不稳定（有时有 ref、有时没有） | 方案 C 不实现，B 兜底不变；把包样本（脱敏）附在本文件，留给以后再判 |

## 4. 本阶段的兜底（已实现）

- `apps/api/src/conversation-sync-worker.ts`：每天一次（每账号 24h 间隔，`CONVERSATION_SYNC_MESSAGE_COMPARE_INTERVAL_MS`，默认 86400000），对最近 20 个会话拉取远端消息列表（只读，`XianyuImService.listRemoteMessageRefs`，`apps/api/src/xianyu-im-service.ts:301`），本地有、远端无且在远端页面时间窗口内的消息软删除（`reason='recalled'`，`store.softDeleteMessagesNotInSince`）。
- 安全边界：远端拉取失败 → 跳过该会话，什么都不删；远端页为空或无时间戳 → 跳过，不把“没读到”等同于“全撤回”；已标记远端缺失的会话不参与消息级比对。
- 撤回发现的最坏延迟：24 小时（消息级比对间隔）+ 一个比对轮次。这是已知、可接受的延迟，不是 bug。

## 5. 明确不做的事

- 不加任何“撤回解析”分支：没有真实包样本，任何分支都是永远走不到的死代码，还会在误判时删错消息。
- 不把 `contentType === 8` 的系统内容隔离改成撤回：那是系统通知，不是撤回。
- 不在沙箱里伪造一次“撤回推送通过”的验证记录。
