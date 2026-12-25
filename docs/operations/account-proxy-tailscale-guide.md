# 账号级代理与 Tailscale 手机出口节点运维指南

本功能用于将服务器上单个闲鱼账号的全部出站流量强制绑定到指定代理或 Tailscale 手机出口节点，实现**服务器与手机出口 IP 统一**及**多账号严格隔离**。

## 1. 流量覆盖与安全边界

开启账号代理（`mode = tailscale_exit_node` 或 `mode = proxy`）后：
- **强制走代理的闲鱼流量**：MTOP API（含 `api` 与 `worker` 进程）、聊天图片上传、闲鱼 IM WebSocket 长连接与 Token 刷新、扫码登录、账密登录 HTTP 与官方设备 SDK 无头浏览器、风控滑块/远程人工验证浏览器、闲鱼侧商品/外部图片抓取。
- **自动禁用前端原生验证**：开启代理的账号会自动关闭管理员本地浏览器的前端原生验证（服务端返回 `409 VERIFICATION_NATIVE_DISABLED_FOR_PROXY`），统一改走服务器代理内的远程验证浏览器，防止管理员电脑 IP 混入。
- **严格不走代理的流量**：AI 大模型接口、对象存储 MinIO、API↔Worker 内部 RPC、第三方卡密接口。
- **Fail-Closed（断网不回退）**：出口设备离线、代理不可达、超时或认证失败时，请求直接返回 `ACCOUNT_PROXY_*` 错误，绝不回退云服务器直连 IP，且不会误判为 Cookie 过期。
- **SSRF 防护**：默认拦截云元数据地址（`169.254.0.0/16`、阿里云元数据与内网 DNS `100.100.100.200` / `100.100.2.136` / `100.100.2.138`、`metadata.google.internal`）、Docker 内部服务名（`postgres`、`redis`、`object-storage`、`api`、`worker`、`tailscale-gateway`）与本机回环地址；放行 Tailscale CGNAT 网段 `100.64.0.0/10`（含 `100.100.x.y`）。

## 2. 推荐方式：内置托管 `tailscale-gateway` + 手机 Exit Node（零额外手机 App、零手动 `docker run`）

仓库的 `docker-compose.yml` 与 `compose.prod.yml` 已内置受管服务 `tailscale-gateway`，通过单一服务按账号隔离托管 userspace `tailscaled` 实例，经单端口 RFC 1929 认证 SOCKS5 路由隔离不同闲鱼账号的流量，并将节点状态持久化到 `tailscale_gateway_data` 卷中。

### 2.1 手机端准备（仅需 Tailscale App）
1. 本切片的手机出口验收目标为 Android；在支持作为出口节点的设备上安装官方 Tailscale App 并登录你的 Tailnet。不要将未验收平台视为已支持。
2. 在手机 Tailscale App 中开启 **Run as exit node（作为出口节点）**，并在 Tailscale Admin Console 批准该设备的 Exit Node 权限。
3. 无需安装任何第三方代理 App。

### 2.2 后台配置（全部在「系统设置 → 网络代理」完成）
1. 在「账号管理」点击目标账号行的 **「代理」** 按钮跳转至「系统设置 → 网络代理」（账号页仅提供跳转）。
2. 代理模式选择 **`Tailscale 手机出口节点（推荐 · 手机免装代理 App）`**。
3. 接入 Tailnet（任选其一，节点状态持久化后重启不需重登）：
   - **页面填入 Tailscale Auth Key（免点授权页）**：在 Tailscale 控制台 `Settings → Keys` 生成 Auth Key（勾选 **Reusable** 可多账号复用），粘贴到页面「Tailscale Auth Key」输入框并点击 **「使用 Auth Key 自动接入」**。
   - **网页授权链接兜底**：不填 Key 直接点 **「无 Key 时使用网页授权链接」**，在浏览器打开链接确认一次即可。
4. 在自动拉取的 **「选择出口设备」** 下拉框选中对应手机，点击 **「测试连通性并查看出口 IP」** 核对出口 IP 与手机一致后点击 **「保存代理配置」**。

> 多账号隔离：为每个闲鱼账号分别绑定不同的 Tailscale 出口手机即可；如多个账号绑定了同一出口设备，页面会自动给出共享出口 IP 提示。

## 3. 备选方式：自定义 SOCKS5 / HTTP(S) 代理（常开电脑 / 既有代理服务）

若希望经家庭常开电脑的 `gost` 或已有代理服务转发：
1. 在常开电脑安装 Tailscale 并运行仅监听 Tailscale 内网地址的认证 SOCKS5 代理，例如：
   ```powershell
   .\gost.exe -L "socks5://xyproxy:请替换为强密码@100.64.0.11:10808"
   ```
2. 若该设备同时开启了 Clash TUN 模式：
   - 在 `tun.route-exclude-address` 添加 `100.64.0.0/10`，在 `dns.fake-ip-filter` 添加 `*.tailscale.com` 与 `*.ts.net`；
   - 在 `rules` 顶部为 `gost` 进程与 `goofish.com` / `taobao.com` / `alicdn.com` / `alibaba.com` / `aliyun.com` / `aliyuncs.com` / `mmstat.com` 添加 `DIRECT` 规则，保持规则模式（Rule）。
3. 在「系统设置 → 网络代理」选择 **`自定义 SOCKS5 / HTTP(S) 代理`**，填写协议（推荐 `SOCKS5（远程 DNS）`）、主机、端口及用户名密码，测试并保存。

## 4. 服务端环境变量说明

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `TAILSCALE_GATEWAY_URL` | `http://tailscale-gateway:18090`（Compose） | 内网托管网关控制面地址 |
| `TAILSCALE_GATEWAY_PROXY_HOST` | `tailscale-gateway`（Compose）/ `127.0.0.1`（本地开发） | 托管网关 SOCKS5 多路路由主机 |
| `TAILSCALE_GATEWAY_SOCKS_PORT` | `18091` | 托管网关 SOCKS5 多路路由端口 |
| `TAILSCALE_GATEWAY_TOKEN` | Compose 默认内网令牌（生产请在 `.env` 配置随机强密钥） | 控制面与 RFC 1929 SOCKS5 鉴权令牌 |
| `ACCOUNT_PROXY_ALLOWED_CIDRS` | 空 | 可设为 `100.64.0.0/10` 收窄自定义代理网段 |
| `ACCOUNT_PROXY_ALLOWED_HOSTS` | 空 | 可选自定义代理主机名白名单 |
| `ACCOUNT_PROXY_ALLOW_LOOPBACK` | `false` | 仅本地测试时开启，生产保持 `false` |
| `ACCOUNT_PROXY_TEST_IP_URLS` | `https://myip.ipip.net/s,https://ifconfig.me/ip,https://api.ipify.org?format=json` | 连通性测试使用的出口 IP 探测列表 |
| `ACCOUNT_PROXY_TEST_XIANYU_URL` | `https://www.goofish.com/` | 连通性测试使用的闲鱼可达性探测地址 |

## 5. 验证与故障排查

运行 `npm run test:account-proxy`，依次执行网关测试、账号代理传输/API 测试、PostgreSQL 持久化测试和 Chrome CDP 页面测试。需要本机 Chrome、Node/npm 以及可访问的测试 PostgreSQL；浏览器测试创建独立数据库、应用全部迁移并在退出时清理，不使用真实闲鱼凭证。

网关仅在确认目标出口处于运行状态后接纳新连接；SOCKS 身份同时绑定账号 ID 与数据库指定的出口 IP。配置切换、连接测试或恢复期间，若实际出口与请求指定出口不一致，新连接直接失败，不转发至其他出口。CLI 失败响应不包含命令参数，避免 Auth Key 泄露。重启后不能仅凭 manifest 中记录的出口意图开放流量。

页面截图与本轮验证边界见 [交付核验记录](../evidence/account-proxy-20261216/README.md)。独立测试中的合成出口 IP 不能作为手机或生产出口验证证据。

## 6. 发布与回滚

发布继续使用 GitHub 合入的 `origin/main`、既有 Actions 与 `scripts/deploy-production.sh`。078/079 为新增配置表和出口字段的增量迁移，历史账号无代理配置时保持直连。API、Worker 和网关应使用同一发布版本；新版本 SOCKS 身份包含预期出口，不能仅回滚其中一个服务。

回滚通过 revert PR 和既有发布流程完成，保留数据库表、加密代理配置及 `tailscale_gateway_data` 卷。旧版本可能不执行账号代理隔离；对需要强制代理的账号，先停止相关 API/Worker 写入与自动任务，确认回滚后的出站策略再恢复。不要通过删除持久化卷或降级成直连来恢复连通性。本轮未执行生产发布、生产回滚或真实手机重新接入。
