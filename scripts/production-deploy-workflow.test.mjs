import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = await readFile(new URL('../.github/workflows/deploy-production.yml', import.meta.url), 'utf8');
const deployScript = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8');
const apiDockerfile = await readFile(new URL('../apps/api/Dockerfile', import.meta.url), 'utf8');
const gatewayDockerfile = await readFile(new URL('../apps/tailscale-gateway/Dockerfile', import.meta.url), 'utf8');

test('网关从官方固定版本安装包构建并校验摘要，不依赖 GHCR 浮动标签', () => {
  assert.doesNotMatch(gatewayDockerfile, /ghcr\.io|:latest/);
  assert.match(gatewayDockerfile, /pkgs\.tailscale\.com\/stable\/tailscale_1\.104\.7_amd64\.tgz/);
  assert.match(gatewayDockerfile, /e56693ff74a64f2591b7e819c280635a100aae1ddfb0ef058fcd052b7cd8d16c/);
  assert.match(gatewayDockerfile, /COPY --from=tailscale-bin .*ca-certificates\.crt/);
});

test('镜像准备有超时和重试，且在停止旧服务之前完成', () => {
  assert.match(deployScript, /source .*deploy-command\.sh/);
  assert.match(deployScript, /deploy_prepare_command '构建网关和业务镜像'/);
  assert.match(deployScript, /docker compose --progress plain/);
  assert.ok(deployScript.indexOf("deploy_prepare_command '构建网关和业务镜像'") < deployScript.indexOf('stop -t 120 api worker'));
  assert.match(deployScript, /curl --connect-timeout 5 --max-time 10/);
});

test('production workflow deploys every main push and supports manual runs', () => {
  assert.match(workflow, /push:\s*[\s\S]*branches:\s*[\s\S]*- main/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /group: production-deploy/);
});

test('production workflow pins SSH host verification and deployment inputs', () => {
  assert.match(workflow, /StrictHostKeyChecking=yes/);
  assert.match(workflow, /DEPLOY_SSH_KEY/);
  assert.match(workflow, /DEPLOY_KNOWN_HOSTS/);
  assert.match(workflow, /DEPLOY_PATH/);
});

test('production workflow verifies the pushed SHA before deployment', () => {
  assert.match(workflow, /git fetch --prune origin main/);
  assert.match(workflow, /git pull --ff-only origin main/);
  assert.match(workflow, /actual_sha=.*git rev-parse HEAD/);
  assert.match(workflow, /actual_sha.*EXPECTED_SHA/);
  assert.match(workflow, /bash scripts\/deploy-production\.sh/);
  assert.doesNotMatch(workflow, /deploy-production-frontend\.sh/);
});

test('production deploy keeps UI and API in one verified entrypoint', () => {
  assert.match(deployScript, /build_frontend\(\)/);
  assert.match(deployScript, /npm ci --no-audit --no-fund/);
  assert.match(deployScript, /apps\/web\/dist/);
  assert.match(deployScript, /npm run build:web/);
  assert.match(deployScript, /frontend_mutation_started=1/);
  assert.match(deployScript, /rollback_frontend\(\)/);
  assert.match(deployScript, /wait_for_text "\$PUBLIC_BASE_URL\//);
  assert.match(deployScript, /infra_up_args=\(-d\)/);
  assert.doesNotMatch(deployScript, /up -d --build --force-recreate[\s\S]*postgres redis object-storage/);
  assert.ok(deployScript.indexOf('build_frontend') < deployScript.indexOf('up -d --force-recreate api worker'));
});

test('production deploy migrates the existing volume before API and Worker startup', () => {
  assert.match(deployScript, /wait_for_postgres/);
  assert.match(deployScript, /docker compose -f "\$COMPOSE_FILE" run --rm --no-deps api node scripts\/migrate\.mjs/);
  const migrationIndex = deployScript.indexOf('node scripts/migrate.mjs');
  const apiStartupIndex = deployScript.indexOf('up -d --force-recreate api worker');
  assert.ok(migrationIndex >= 0 && apiStartupIndex > migrationIndex);
  assert.match(apiDockerfile, /COPY apps\/api\/scripts\/migrate\.mjs \.\/scripts\/migrate\.mjs/);
  assert.match(apiDockerfile, /COPY apps\/api\/migrations \.\/migrations/);
});

test('production release clears historical deleted accounts before publishing the new UI', () => {
  const purge = deployScript.indexOf('node scripts/purge-deleted-account.mjs');
  assert.ok(purge > deployScript.indexOf('wait_for_status "http://127.0.0.1:$UPSTREAM_PORT/readyz"'));
  assert.ok(purge < deployScript.indexOf('backend_validated=1', purge));
  assert.ok(purge < deployScript.indexOf('sudo rsync -a --delete apps/web/dist/'));
  assert.match(deployScript, /--all-deleted --apply --im-owner-url=http:\/\/127\.0\.0\.1:8080/);
  assert.match(apiDockerfile, /COPY apps\/api\/scripts\/purge-deleted-account\.mjs \.\/scripts\/purge-deleted-account\.mjs/);
});

test('已激活发货 gate 时允许从中断停机状态恢复部署，不因旧容器未运行死锁', () => {
  assert.match(deployScript, /run --rm --no-deps api test -f scripts\/verify-delivery-cutover\.mjs/);
  assert.match(deployScript, /run --rm --no-deps worker test -f scripts\/verify-delivery-cutover\.mjs/);
  assert.match(deployScript, /service_running\(\)/);
  assert.match(deployScript, /if service_running "\$svc"; then[\s\S]*exec -T "\$svc" test -f scripts\/verify-delivery-cutover\.mjs/);
  assert.match(deployScript, /if \(\( first_cutover == 1 \)\); then[\s\S]*backend_services_running \|\| fail '旧 API\/worker 未同时运行/);
});
