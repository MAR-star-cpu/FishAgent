import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('compose.prod.yml DATABASE_URL follows POSTGRES_DB / POSTGRES_USER (stage 8)', async () => {
  const content = await readFile(path.join(root, 'compose.prod.yml'), 'utf8');
  const databaseUrls = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('DATABASE_URL:'));
  // api + worker: both must use the variables, never a hardcoded db/user.
  assert.equal(databaseUrls.length, 2, `expected 2 DATABASE_URL lines, got ${databaseUrls.length}`);
  for (const line of databaseUrls) {
    assert.match(
      line,
      /^DATABASE_URL: postgres:\/\/\$\{POSTGRES_USER\}:\$\{POSTGRES_PASSWORD\}@postgres:5432\/\$\{POSTGRES_DB\}$/,
      `DATABASE_URL must be built from POSTGRES_USER / POSTGRES_PASSWORD / POSTGRES_DB: ${line}`,
    );
    assert.doesNotMatch(line, /xianyu_agent|xianyu:/, `DATABASE_URL must not hardcode the db/user: ${line}`);
  }
  // The postgres service itself must use the same variables.
  assert.match(content, /POSTGRES_DB: \$\{POSTGRES_DB\}/);
  assert.match(content, /POSTGRES_USER: \$\{POSTGRES_USER\}/);
});

test('default Compose passes the sync, retention and generation settings through to API and worker', async () => {
  const source = await readFile(path.join(root, 'docker-compose.yml'), 'utf8');
  for (const service of ['api', 'worker']) {
    const block = source.split('\n  ' + service + ':')[1].split(/\n  [a-z-]+:/)[0];
    for (const key of ['CONVERSATION_SYNC_WORKER_ENABLED', 'CONVERSATION_SYNC_RECENT_CONVERSATIONS', 'CONVERSATION_SYNC_REMOTE_MESSAGE_LIMIT',
      'CONVERSATION_SYNC_MESSAGE_COMPARE_INTERVAL_MS', 'MESSAGE_RETENTION_DAYS', 'AUTO_LISTING_GENERATION_WORKER_ENABLED',
      'AUTO_LISTING_GENERATION_WORKER_POLL_MS', 'AUTO_LISTING_GENERATION_WORKER_BATCH_SIZE']) {
      assert.ok(block.includes(key + ': ${' + key + ':-'), service + ' must pass ' + key);
    }
  }
});
