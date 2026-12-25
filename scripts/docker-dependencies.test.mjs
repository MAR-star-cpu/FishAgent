import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dockerfile = await readFile(path.join(root, 'apps/api/Dockerfile'), 'utf8');

for (const filename of ['docker-compose.yml', 'compose.prod.yml']) {
  test(filename + ' gives both services access to the workspace lockfile', async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'xianyu-docker-deps-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const envFile = path.join(directory, '.env');
    await writeFile(envFile, 'POSTGRES_PASSWORD=fixture-only\nOBJECT_STORAGE_ACCESS_KEY=fixture-only\nOBJECT_STORAGE_SECRET_KEY=fixture-only\n');
    const config = JSON.parse(execFileSync('docker', [
      'compose', '--env-file', envFile, '-f', path.join(root, filename),
      '--profile', 'full', 'config', '--no-env-resolution', '--format', 'json',
    ], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    for (const service of ['api', 'worker']) {
      const build = config.services[service].build;
      assert.equal(path.resolve(build.context), path.resolve(root));
      assert.equal(build.dockerfile, 'apps/api/Dockerfile');
    }
  });
}

test('build and runtime install API dependencies from the same root lockfile', () => {
  const installs = dockerfile.split('\n').filter(line => /^RUN npm (?:ci|install)/.test(line));
  assert.equal(installs.length, 2);
  for (const line of installs) {
    assert.match(line, /^RUN npm ci /);
    assert.match(line, /--workspace apps\/api/);
    assert.match(line, /--include-workspace-root=false/);
    assert.match(line, /--ignore-scripts/);
  }
  assert.match(installs[1], /--omit=dev/);
  const stages = dockerfile.split(/^FROM /m).slice(1);
  for (const stage of stages) {
    const install = stage.indexOf('RUN npm ci ');
    assert.ok(install >= 0);
    for (const manifest of ['package.json package-lock.json', 'apps/api/package.json', 'apps/web/package.json']) {
      const copy = stage.indexOf('COPY ' + manifest);
      assert.ok(copy >= 0 && copy < install, manifest + ' must be copied before npm ci');
    }
  }
  assert.match(dockerfile, /COPY --from=build \/app\/apps\/api\/dist \.\/dist/);
  assert.match(dockerfile, /WORKDIR \/app\/apps\/api/);
});
