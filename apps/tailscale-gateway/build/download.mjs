import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function downloadVerified(url, checksum, destination, { timeoutMs = 90_000, attempts = 3 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw new Error('SHA-256 校验失败');
      await writeFile(destination, bytes);
      console.log(`Tailscale 官方安装包下载和校验成功：${bytes.length} 字节`);
      return;
    } catch (error) {
      console.error(`Tailscale 下载失败（${attempt}/${attempts}）：${error.name}`);
      if (attempt === attempts) throw new Error('Tailscale 官方安装包下载或完整性校验失败');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.arch !== 'x64') throw new Error('生产网关安装包要求 linux/amd64');
  await downloadVerified(...process.argv.slice(2, 5));
}
