import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { downloadVerified } from './download.mjs';

const payload = Buffer.from('官方安装包测试内容');
const digest = createHash('sha256').update(payload).digest('hex');

for (const scenario of ['success', 'retry', 'corrupt', 'timeout']) {
  test(`下载完整性和失败行为：${scenario}`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tailscale-download-'));
    const output = path.join(dir, 'archive.tgz');
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      if (scenario === 'timeout') return;
      if (scenario === 'retry' && requests === 1) { res.writeHead(503); res.end(); return; }
      res.end(scenario === 'corrupt' ? '损坏的内容' : payload);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
    const run = () => downloadVerified(`http://127.0.0.1:${server.address().port}`, digest, output, { attempts: 2, timeoutMs: 100 });
    if (scenario === 'corrupt' || scenario === 'timeout') {
      await assert.rejects(run(), /下载或完整性校验失败/);
      await assert.rejects(access(output));
      assert.equal(requests, 2);
    } else {
      await run();
      assert.deepEqual(await readFile(output), payload);
      assert.equal(requests, scenario === 'retry' ? 2 : 1);
    }
  });
}
