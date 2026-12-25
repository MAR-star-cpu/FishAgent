import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

function sendModes(t, filename, { shellValue, fileValue } = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'xianyu-send-mode-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const envFile = path.join(directory, '.env');
  writeFileSync(envFile, 'POSTGRES_PASSWORD=fixture-only\nOBJECT_STORAGE_ACCESS_KEY=fixture-only\nOBJECT_STORAGE_SECRET_KEY=fixture-only\n'
    + (fileValue === undefined ? '' : 'AUTO_REPLY_SEND_MODE=' + fileValue + '\n'));
  const env = { ...process.env };
  delete env.AUTO_REPLY_SEND_MODE;
  if (shellValue !== undefined) env.AUTO_REPLY_SEND_MODE = shellValue;
  const config = JSON.parse(execFileSync('docker', [
    'compose', '--project-directory', directory, '--env-file', envFile,
    '-f', path.join(projectRoot, filename), '--profile', 'full', 'config', '--format', 'json',
  ], { cwd: projectRoot, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  return ['api', 'worker'].map((name) => config.services[name].environment.AUTO_REPLY_SEND_MODE);
}

for (const filename of ['docker-compose.yml', 'compose.prod.yml']) {
  for (const [label, options, expected] of [
    ['missing mode defaults to live', {}, 'live'],
    ['empty mode defaults to live', { fileValue: '' }, 'live'],
    ['explicit live is preserved', { fileValue: 'live' }, 'live'],
    ['explicit simulate is preserved', { fileValue: 'simulate' }, 'simulate'],
    ['shell overrides the env file', { fileValue: 'live', shellValue: 'simulate' }, 'simulate'],
    ['empty shell override defaults to live', { fileValue: 'simulate', shellValue: '' }, 'live'],
  ]) {
    test(filename + ': ' + label, (t) => {
      assert.deepEqual(sendModes(t, filename, options), [expected, expected]);
    });
  }
}
