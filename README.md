<div align="center">

<img src="apps/web/public/brand/agent-fish.svg" alt="FishAgent Logo" width="84" height="84" />

<h1>FishAgent</h1>

<p>
  <strong>面向闲鱼卖家的自托管 AI 运营平台</strong><br />
  集闲鱼 AI 客服自动回复、Workspace 运营工作区、AI 协作发布商品与卡密自动发货于一体<br />
  <sub>Self-hosted Xianyu (Goofish / IdleFish) AI Agent for automated customer service, auto-reply, AI product publishing, order management, and digital auto-delivery.</sub>
</p>

<p>
  <a href="https://github.com/chemmhi/FishAgent/tags"><img src="https://img.shields.io/badge/version-v0.1.0-245A8D?style=flat-square" alt="Version v0.1.0" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-17212F?style=flat-square" alt="License AGPL-3.0-only" height="20" /></a>
  <a href="#快速开始"><img src="https://img.shields.io/badge/Node.js-24.12%2B-2E7D32?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 24.12+" height="20" /></a>
  <a href="#项目结构"><img src="https://img.shields.io/badge/React_19-TypeScript-245A8D?style=flat-square&logo=react&logoColor=white" alt="React 19 & TypeScript" height="20" /></a>
  <a href="#系统架构"><img src="https://img.shields.io/badge/PostgreSQL_17-Redis_7_%C2%B7_MinIO-334155?style=flat-square" alt="PostgreSQL 17, Redis 7, MinIO" height="20" /></a>
  <a href="compose.prod.yml"><img src="https://img.shields.io/badge/Docker-Compose-0284C7?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" height="20" /></a>
</p>

<p>
  <a href="#核心能力">核心能力</a> &nbsp;·&nbsp;
  <a href="#系统架构">系统架构</a> &nbsp;·&nbsp;
  <a href="#界面预览">界面预览</a> &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
  <a href="#命令速查">命令速查</a> &nbsp;·&nbsp;
  <a href="#部署与文档">部署与文档</a> &nbsp;·&nbsp;
  <a href="#star-趋势">Star 趋势</a> &nbsp;·&nbsp;
  <a href="#交流群与赞赏支持">交流群与赞赏支持</a> &nbsp;·&nbsp;
  <a href="#贡献者">贡献者</a>
</p>

<br />

<img src="docs/readme/agent-dynamics.png" alt="FishAgent 自动回复 Agent 实时运行动态与链路可观测面板" width="100%" />

<p><sub><em>FishAgent 运营控制台 — 自动回复 Agent 全链路实时监控、执行分布与可追溯运行记录</em></sub></p>

</div>

---

## 核心能力

FishAgent 将闲鱼店铺的**买家接待、商品上新、账号治理与订单履约**整合在同一套自托管运行时中，让 AI 围绕真实业务事实执行任务，并在关键节点保留清晰的人工接管与确认边界。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>01 · 事实驱动的 AI 客服 Agent</h3>
      <p>
        按买家问题按需调用工具，实时检索<strong>历史对话、关联商品、店铺目录与订单事实</strong>，避免脱离上下文的泛化回复。支持在线聊天一键人工接管、系统用户 ID 池防误触，并在「Agent 动态」全程追踪<strong>网关接收 → 意图识别 → 上下文读取 → 回复生成 → 提交落库</strong>五个阶段与异常状态。
      </p>
      <p>
        <a href="docs/agent/auto-reply/design.md">自动回复设计 →</a> &nbsp;·&nbsp;
        <a href="docs/operations/xianyu-system-users.md">系统用户 ID 池 →</a>
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>02 · 商品知识库与模型高可用</h3>
      <p>
        支持按商品从历史买家会话中提炼并补充<strong>商品知识库</strong>，也可在 Workspace 中持续生成、脱敏与优化商品资料，让客服回复贴合商品真实细节。内置<strong>双模型供应商主备切换</strong>，按故障条件自动触发切换、熔断与恢复探测，亦可按需手动指定供应商。
      </p>
      <p>
        <a href="docs/model-provider-failover-v2.md">主备切换架构 →</a> &nbsp;·&nbsp;
        <a href="docs/agent/workspace/WS-VS-05-platform-takeover.md">Workspace 知识库能力 →</a>
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>03 · Workspace 运营副驾与 AI 协作发布</h3>
      <p>
        填写基础商品资料与图片即可调用 <strong>AI 一键优化商品文案</strong>；亦可在 Workspace 通过自然语言完成经营查询（账号健康、经营指标、商品、订单）以及商品同步、资料编辑、卡券配置与单品发布预览，所有写操作均受<strong>权限策略与二次确认</strong>严格约束后再提交至闲鱼。
      </p>
      <p>
        <a href="docs/agent/workspace/WS-VS-02-product-publish-confirmation.md">商品发布确认流程 →</a> &nbsp;·&nbsp;
        <a href="docs/agent/workspace/WS-VS-05-platform-takeover.md">Workspace 权限边界 →</a>
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>04 · 多账号治理与自动化履约交付</h3>
      <p>
        统一支持<strong>扫码、账号密码与 Cookie 登录</strong>，集中监控账号授权与消息通道状态；管理员通过邀请码开放团队准入，业务数据按用户与授权账号严格隔离。按商品配置付款后自动交付规则，支持<strong>文本、卡密、图片及外部 API</strong>，内置批次管理、库存预留、防重发与全链路交付记录。
      </p>
      <p>
        <a href="docs/invite-registration/PLAN.md">邀请码与用户隔离 →</a> &nbsp;·&nbsp;
        <a href="docs/automation/product-automation-contract.md">商品自动化约定 →</a>
      </p>
    </td>
  </tr>
</table>

---

## 系统架构

FishAgent 由 `Web 运营控制台`、`API 服务`、`独立 Worker` 及 `PostgreSQL / Redis / MinIO` 基础设施协同运行，将买家实时消息闭环与运营者协作闭环解耦并统一纳入审计与观测：

```mermaid
flowchart LR
    subgraph Buyer["买家侧实时闭环"]
        direction TB
        XY["闲鱼消息网关 / 订单事件"]
        Filter["系统用户池过滤<br/>人工接管检测"]
        AutoAgent["自动回复 Agent<br/>会话 · 商品 · 知识库 · 订单工具"]
        Delivery["自动化履约引擎<br/>文本 · 卡密 · 图片 · API<br/>库存预留与去重"]
    end

    subgraph Ops["运营控制台（React 19 + Vite）"]
        direction TB
        Console["仪表盘 · 账号 · 聊天<br/>商品 · 卡券 · 订单 · 设置"]
        WS["Workspace 运营 Agent<br/>自然语言编排 + 二次确认"]
        Obs["Agent 动态<br/>5 阶段追踪与异常审计"]
    end

    subgraph Core["运行时与模型治理"]
        direction TB
        LLM["模型网关（主 / 备供应商）<br/>自动切换 · 熔断 · 恢复探测"]
        Infra["PostgreSQL 17 · Redis 7 · MinIO<br/>用户 / 账号隔离与资产存储"]
    end

    XY --> Filter --> AutoAgent
    XY --> Delivery
    AutoAgent <--> LLM
    AutoAgent --> Obs
    Console <--> Infra
    WS <--> LLM
    WS --> Infra
    AutoAgent <--> Infra
    Delivery <--> Infra

    style AutoAgent fill:#245A8D,color:#ffffff,stroke:#1B456D
    style WS fill:#245A8D,color:#ffffff,stroke:#1B456D
    style LLM fill:#17212F,color:#ffffff,stroke:#334155
    style Delivery fill:#0F766E,color:#ffffff,stroke:#115E59
```

---

## 界面预览

### 核心工作流精选

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/dashboard.png" alt="经营仪表盘" width="100%" />
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/product-publish.png" alt="AI 协作发布商品" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <p align="center"><strong>经营仪表盘</strong><br /><sub>销售额趋势、AI 闭环率、待人工风险与商品交付状态总览</sub></p>
    </td>
    <td width="50%" align="center">
      <p align="center"><strong>AI 协作发布商品</strong><br /><sub>自动类目识别、多图管理与一键 AI 文案优化</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/network-proxy.png" alt="本地网络代理：通过 Tailscale 选择手机出口设备并测试出口 IP" width="100%" />
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/settings.png" alt="自动回复 Agent 与模型设置" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <p align="center"><strong>本地网络代理</strong><br /><sub>按账号绑定手机或自定义代理出口，支持出口 IP 检测与断网不回退</sub></p>
    </td>
    <td width="50%" align="center">
      <p align="center"><strong>Agent 与系统设置</strong><br /><sub>提示词、工具调用上限、超时参数、模型主备与邀请码治理</sub></p>
    </td>
  </tr>
</table>

每个闲鱼账号可独立选择 **Tailscale 手机出口节点**或 **SOCKS5 / HTTP(S) 代理**，让服务器侧该账号的闲鱼请求经指定设备的网络出口访问。进入「账号管理 → 代理」或「设置 → 网络代理」，选择出口设备、测试连通性并核对出口 IP 后保存。开启代理后，代理不可用时请求会报错，不回退服务器直连；AI 模型、对象存储与内部服务不经过账号代理。详见 [网络代理配置指南](docs/operations/account-proxy-tailscale-guide.md)。

<details>
<summary><strong>展开查看其余控制台页面（Workspace · 账号管理 · 在线聊天 · 商品目录 · 卡券管理 · 订单管理）</strong></summary>

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/workspace.png" alt="Workspace 运营工作区" width="100%" />
      <p align="center"><strong>Workspace</strong><br /><sub>自然语言对话式运营副驾，支持连续上下文与工具编排</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/accounts.png" alt="账号管理" width="100%" />
      <p align="center"><strong>账号管理</strong><br /><sub>多账号授权、消息连接健康与自动回复开关集中管控</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/messages.png" alt="在线聊天" width="100%" />
      <p align="center"><strong>在线聊天</strong><br /><sub>实时会话检索、未读筛选与人工随时接管回复</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/products.png" alt="商品管理" width="100%" />
      <p align="center"><strong>商品管理</strong><br /><sub>商品同步、知识库维护与批量自动化交付配置</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/coupons.png" alt="卡券管理" width="100%" />
      <p align="center"><strong>卡券管理</strong><br /><sub>卡密批次启停、库存管理与商品自动交付绑定</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/orders.png" alt="订单管理" width="100%" />
      <p align="center"><strong>订单管理</strong><br /><sub>同步闲鱼订单、检索交易状态并追溯履约交付记录</sub></p>
    </td>
  </tr>
</table>

</details>

---

## 快速开始

### 环境要求

| 组件 | 版本要求 | 说明 |
| --- | --- | --- |
| **Node.js** | `>=24.12.0 <25` | 运行 API、Worker 与前端构建工具链 |
| **npm** | `>=11.6.0 <12` | 管理根目录 npm workspaces 依赖 |
| **Docker Compose** | 最新稳定版 | 编排 PostgreSQL 17、Redis 7 与 MinIO |
| **Google Chrome** | 正式版 | 用于真实闲鱼账号登录与风控验证链路 |

### 四步启动本地开发环境

**1. 初始化环境变量文件**（在仓库根目录执行，不会覆盖已有的 `.env`）：

```powershell
# Windows (PowerShell)
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

```bash
# macOS / Linux (Bash)
[ -f .env ] || cp .env.example .env
```

**2. 安装工作区依赖**（自动停止可能占用原生模块的本地开发进程）：

```bash
npm run deps:ci
```

**3. 配置持久化加密密钥**：

在 `.env` 中设置长期保存的 `CREDENTIAL_ENCRYPTION_KEY`。

> [!IMPORTANT]
> 已有加密数据的实例必须继续使用原有 `CREDENTIAL_ENCRYPTION_KEY`，切勿随意轮换，否则已保存的账号凭据将无法解密。

**4. 启动全栈服务**（请先确认 Docker 已启动）：

```bash
npm run dev
```

> [!TIP]
> **首次初始化引导**
> 1. `npm run dev` 会自动准备 PostgreSQL、Redis 与 MinIO，执行数据库迁移并拉起 Web、API 和 Worker。
> 2. 打开终端输出的 Web 地址，首次访问时按引导创建管理员账号。
> 3. 进入 **「账号管理」** 绑定闲鱼账号，在 **「设置」** 中配置模型供应商与自动回复策略即可投入使用。
> 4. 默认运行在真实闲鱼模式且回复发送模式为 `live`；如需仅演练不真实外发，可在 `.env` 中将 `AUTO_REPLY_SEND_MODE` 设为 `simulate`。

Docker Compose（本地 `full` profile 与 `compose.prod.yml`）在 `AUTO_REPLY_SEND_MODE` 未配置或为空时也默认使用 `live`，API 与 Worker 保持一致。已有 `.env` 显式配置的 `simulate` 会继续保留；若消息已生成但未真正发到闲鱼，请先将它改为 `AUTO_REPLY_SEND_MODE=live`，再按原部署方式重新创建 API 和 Worker 容器（仅重启不会加载新环境变量）：

```bash
# 本地 Compose
docker compose --profile full up -d --force-recreate api worker
# 生产 Compose
docker compose -f compose.prod.yml up -d --force-recreate api worker
```

`live` 只打开环境发送门禁，仍需账号在线且自动回复设置允许真实发送。回退演练时将 `.env` 设为 `AUTO_REPLY_SEND_MODE=simulate` 并重新创建这两个容器；不会修改账号设置或数据库。

---

## 命令速查

以下命令均在**仓库根目录**执行。

### 特色运营与诊断命令

| 场景 | 命令 | 用途与常用参数 |
| --- | --- | --- |
| **初始化商品知识库** | `npm run knowledge-base:init` | 从历史买家会话补充已有商品知识库，输出更新、跳过与失败统计。默认遍历全部管理员，可用 `-- --admin-id=<ID>` 限定范围。 |
| **提炼卖家风格提示词** | `npm --workspace apps/api run optimize:seller-style-prompt` | 从历史会话提炼卖家回复风格并生成提示词，抽样评估并保留各版本产物。可用 `-- --account-id <UUID>` 限定账号，或 `-- --skip-model` 生成本地草稿。 |
| **实时排查自动回复** | `npm run monitor:auto-reply` | 打开本地实时诊断面板，在开发服务运行时直观查看入站消息、模型/工具调用、发送结果与异常详情。 |
| **预览知识库脱敏** | `npm --workspace apps/api run knowledge-base:redact -- --dry-run` | 预览现有商品知识库的脱敏影响范围；确认无误后移除 `--dry-run` 即可写回数据库。 |

### 日常开发与构建命令

| 命令 | 说明 |
| --- | --- |
| `npm run deps:ci` | 停止本地开发进程并按 `package-lock.json` 干净安装依赖 |
| `npm run dev` | 准备基础设施服务、执行数据库迁移并启动 Web、API 与 Worker |
| `npm run dev:stop` | 停止所有受管理的本地开发进程 |
| `npm run typecheck` | 执行前后端 TypeScript 静态类型检查 |
| `npm test` | 运行后端与前端自动化测试套件 |
| `npm run build` | 编译并构建生产级前后端产物 |

---

## 项目结构

```text
FishAgent/
├── apps/
│   ├── web/                 # React 19 + Vite 8 + TypeScript 运营控制台前端
│   └── api/                 # Node.js 24 TypeScript API、独立 Worker 与数据库迁移
├── docs/                    # 架构设计、Agent 规范、交付契约与生产运维文档
├── compose.prod.yml         # 自托管生产环境 Docker Compose 编排
├── docker-compose.yml       # 本地开发基础设施编排（PostgreSQL / Redis / MinIO）
└── AGENTS.md                # 项目协作规范与工程约束
```

---

## 部署与文档

生产环境自托管统一使用 [`compose.prod.yml`](compose.prod.yml)。关于环境变量配置、数据库迁移、数据卷备份与版本回滚的完整步骤，请参阅 **[生产部署指南](docs/operations/production-deployment.md)**。

### 文档导航

| 领域 | 推荐文档 |
| --- | --- |
| **AI Agent 与模型治理** | [自动回复 Agent 设计](docs/agent/auto-reply/design.md) · [模型主备切换](docs/model-provider-failover-v2.md) |
| **Workspace 与商品发布** | [Workspace 能力与权限](docs/agent/workspace/WS-VS-05-platform-takeover.md) · [商品发布确认流程](docs/agent/workspace/WS-VS-02-product-publish-confirmation.md) |
| **履约交付与账号治理** | [商品自动化约定](docs/automation/product-automation-contract.md) · [自动化交付运维](docs/automation/delivery-cutover-runbook.md) · [邀请码与用户隔离](docs/invite-registration/PLAN.md) |
| **账号网络代理** | [Tailscale 手机出口节点与自定义代理配置](docs/operations/account-proxy-tailscale-guide.md) |
| **安全、风控与生产运维** | [生产部署指南](docs/operations/production-deployment.md) · [密码登录与授权恢复](docs/operations/password-login-investigation-20261105.md) · [系统用户 ID 池](docs/operations/xianyu-system-users.md) · [记录保留与清理](docs/operations/record-retention.md) |
| **研发协作规范** | [项目协作与工程规则](AGENTS.md) · [项目经验与回归约束](docs/PROJECT_LESSONS.md) |

---

## Star 趋势

<div align="center">

<a href="https://www.star-history.com/#chemmhi/FishAgent&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=chemmhi/FishAgent&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=chemmhi/FishAgent&type=Date" />
    <img alt="FishAgent 的 GitHub Star 累计趋势" src="https://api.star-history.com/svg?repos=chemmhi/FishAgent&type=Date" width="100%" />
  </picture>
</a>

<p><sub>图表由 Star History 根据 GitHub Star 历史自动生成，显示可能受缓存影响。</sub></p>

</div>

---

## 交流群与赞赏支持

欢迎加入「闲鱼自动运营」微信群，交流部署使用、功能建议与运营经验。如果 FishAgent 对你有帮助，也欢迎自愿赞赏支持项目维护。

<table>
  <tr>
    <th width="45%" align="center">微信群</th>
    <td width="80" rowspan="3">&nbsp;</td>
    <th width="45%" align="center">赞赏支持</th>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <img src="docs/readme/wechat-group.png" alt="闲鱼自动运营微信群二维码" width="260" />
    </td>
    <td align="center" valign="middle">
      <img src="docs/readme/sponsor.png" alt="chemmhi 的微信赞赏码" width="260" />
    </td>
  </tr>
  <tr>
    <td align="center">扫码加入微信群，交流 FishAgent 使用经验</td>
    <td align="center">如果觉得好用，欢迎请作者喝杯咖啡</td>
  </tr>
</table>

> 微信群二维码标注有效期至 **2026 年 12 月 29 日**。如已过期，请通过 [Issue](https://github.com/chemmhi/FishAgent/issues) 反馈更新。

---

## 贡献者

感谢每一位为 FishAgent 贡献代码、文档、问题反馈与改进建议的开发者。下方贡献者列表基于 GitHub 统计**自动更新**：

<a href="https://github.com/chemmhi/FishAgent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=chemmhi/FishAgent" alt="FishAgent 贡献者列表" />
</a>

---

## 许可证与社区

- **开源协议**：FishAgent 采用 **AGPL-3.0-only** 许可证发布，详见 [LICENSE](LICENSE) 与 [第三方声明](apps/api/THIRD_PARTY_NOTICES.md)。
- **友情链接**：[Linux Do](https://linux.do/)
