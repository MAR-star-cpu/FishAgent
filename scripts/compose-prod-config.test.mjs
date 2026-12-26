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
