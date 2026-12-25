import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

async function isolatedLifecycle(t) {
  // The module locates its PID file relative to import.meta.url, not process.cwd().
  const root = await mkdtemp(path.join(tmpdir(), 'dev-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  await mkdir(scripts);
  const target = path.join(scripts, 'dev-lifecycle.mjs');
  await copyFile(new URL('./dev-lifecycle.mjs', import.meta.url), target);
  const lifecycle = await import(pathToFileURL(target).href);
  assert.equal(lifecycle.pidFilePath, path.join(await realpath(root), '.xianyu-dev.pid'));
  return lifecycle;
}

test('runner pid state round-trips and cleans up', async (t) => {
  const { readPidFile, writePidFile, removePidFile, projectRoot } = await isolatedLifecycle(t);
  assert.equal(readPidFile(), null);
  writePidFile();
  const record = readPidFile();
  assert.equal(record?.pid, process.pid);
  assert.equal(record?.root, projectRoot);
  removePidFile();
  assert.equal(readPidFile(), null);
});

test('ignores incomplete or invalid runner pid records', async (t) => {
  const { pidFilePath, readPidFile } = await isolatedLifecycle(t);
  for (const raw of ['{', '{}', '{"pid":0}', '{"pid":-1}', '{"pid":"123"}']) {
    await writeFile(pidFilePath, raw);
    assert.equal(readPidFile(), null);
  }
});
