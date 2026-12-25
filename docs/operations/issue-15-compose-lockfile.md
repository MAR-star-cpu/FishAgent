# Issue #15：Compose 构建依赖漂移

## 行为与边界

用户通过开发或生产 Compose 构建 API/Worker 时，两阶段均须使用仓库唯一的根 package-lock.json，获得与本地锁定安装相同的依赖。
不修改业务路由、数据库、密码登录协议、SDK 调用或运行配置。

原 Dockerfile 以 apps/api 为上下文执行 npm install，无法读取根锁文件。2026-12-14 对 origin/main（5fe528c）的干净源码安装解析到 Patchright 1.66.0，password-device-sdk.ts 出现与 Issue 截图一致的五条 TS2554 和一条 TS2322。相同源码安装锁定的 1.63.0 后编译通过。

## 实现

- 两套 Compose 的 API/Worker 均使用根构建上下文和 apps/api/Dockerfile。
- Docker 构建和生产阶段均复制根清单、根锁文件与两个 workspace 清单，执行 npm ci，仅选择 API workspace。生产阶段加 --omit=dev。
- --ignore-scripts 避免执行根目录管理本机开发进程的 preinstall；API 依赖不需要生命周期脚本来完成本次安装与运行验证。
- 容器保留 workspace 布局，工作目录改为 /app/apps/api。现有相对命令 node dist/index.js、node dist/worker.js、node scripts/migrate.mjs 继续有效；Compose 中 /app/browser_data、/app/runtime-config 和 /app/pi_skills 的绝对路径不变。
- 根 .dockerignore 使用白名单，仅发送镜像所需的源码、清单、迁移、许可证与指定运行脚本；.env、.git、运行数据和 node_modules 不进入构建上下文。
- scripts/docker-dependencies.test.mjs 验证两套 Compose 的构建上下文及两阶段锁定安装，接入 compose:config 和根 verify 的既有调用链。既有迁移与浏览器容器契约测试同步根上下文路径。

## 已执行的验证

环境：Windows、Node 24.12.0/npm 11.6.2、本机 Chrome、Docker Desktop Linux engine。

| 命令或路径 | 结果 |
| --- | --- |
| 新增回归测试对修复前配置 | 将最终版测试放入 origin/main 的隔离配置快照运行，3/3 均按预期失败；修复后 3/3 通过。生产用例使用 --no-env-resolution，不依赖运营者 .env |
| npm ci --workspace apps/api --include-workspace-root=false --ignore-scripts --no-audit --no-fund | 干净安装成功 |
| npm --workspace apps/api run build | 通过 |
| npm --workspace apps/api run test:password-login | 80/80 通过，含本机真实 Chrome 隐藏 SDK fixture、签名捕获、未签名与超时拒绝；不使用运营账号 |
| node --test scripts/docker-dependencies.test.mjs scripts/production-deploy-workflow.test.mjs scripts/verification-container-config.test.mjs scripts/dev-compose.test.mjs | 17/17 通过 |
| npm run compose:config | 新增回归 3/3 及开发 Compose 配置通过 |
| npm --workspace apps/api run test:compose-migration | 迁移配置与生产验证开关契约通过 |
| docker build --target build -f apps/api/Dockerfile -t xianyu-issue15:build . | Linux 镜像内根锁文件安装、TypeScript 编译及 build 镜像导出通过 |
| build 镜像中的生产安装验证 | 以同样 npm ci 参数加 --omit=dev 安装成功；Patchright 精确为 1.63.0、typescript 不可解析、编译后的 SDK 与 app 模块导入通过 |
| git diff --check | 通过 |

完整 runtime 镜像构建运行约 10 分钟后仍停留在既有 fonts-noto-cjk 系统包下载，已主动停止本次构建；未完成最终镜像导出、Chrome 安装与 runtime 镜像启动验收。不将 build 阶段与独立生产依赖验证称为完整 runtime 镜像验收。当前状态：部分验证；后续网络条件允许时重跑 docker build -f apps/api/Dockerfile -t xianyu-issue15:verify .。
未执行完整 npm run verify、业务数据库/正式页面 E2E 与视觉回归；本次不修改业务与界面，专项 Chrome/HTTP 测试不等同运营账号或生产业务验收。不部署服务器。

## 回滚

如需回滚，通过 revert PR 撤销本次 Dockerfile、Compose、上下文过滤与契约测试变更，不改数据卷或运行配置。撤销后会恢复不使用根锁文件的旧行为，再次全新构建仍可能遇到 #15 的依赖漂移。
