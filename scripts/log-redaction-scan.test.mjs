import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scanner = path.join(root, 'scripts/log-redaction-scan.mjs');

function runScanner(dir) {
  return spawnSync(process.execPath, [scanner, '--dir', dir], { encoding: 'utf8' });
}

test('log-redaction scan passes on the repository', () => {
  const out = spawnSync(process.execPath, [scanner], { cwd: root, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.match(out.stdout, /log-redaction scan passed/);
});

test('repair script no longer logs buyer message body text', async () => {
  const content = await readFile(
    path.join(root, 'apps/api/scripts/repair-xianyu-system-messages.mjs'),
    'utf8',
  );
  assert.match(content, /bodyTextLength/);
  // No console.* line in the script may mention bodyText (the event payload
  // below still carries bodyText as business data into messages.events —
  // that is a store write, not a log line, and the scanner allows it).
  for (const line of content.split('\n')) {
    if (/console\.(log|info|warn|error|debug)/.test(line)) {
      assert.doesNotMatch(line, /bodyText\b/);
    }
  }
});

test('scanner fails on a logging call that prints body text', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'log-redaction-violation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    path.join(dir, 'bad.ts'),
    "console.log(JSON.stringify({ id, bodyText: message.bodyText }));\n",
  );
  const out = runScanner(dir);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /LOG-REDACTION VIOLATION/);
  assert.match(out.stderr, /bad\.ts:1/);
});

test('scanner fails when body text is on a continuation line of a log call', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'log-redaction-multiline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    path.join(dir, 'bad.mjs'),
    'console.log(JSON.stringify({\n  id,\n  bodyText: message.bodyText,\n}));\n',
  );
  const out = runScanner(dir);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /bad\.mjs:1/);
});

test('scanner passes on business reads/writes of body text (no log call)', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'log-redaction-clean-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'nested'), { recursive: true });
  await writeFile(
    path.join(dir, 'nested', 'store.ts'),
    "const rows = await pool.query('select body_text from messages.messages where id=$1', [id]);\n" +
      'const record = { bodyText: row.body_text ? String(row.body_text) : undefined };\n' +
      'return record;\n',
  );
  await writeFile(
    path.join(dir, 'length.ts'),
    'console.log(JSON.stringify({ id, bodyTextLength: text.length }));\n',
  );
  const out = runScanner(dir);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /log-redaction scan passed/);
});
