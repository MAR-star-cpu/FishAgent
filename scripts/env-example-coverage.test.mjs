import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Variables that are intentionally NOT documented in .env.example:
// - test-only / diagnostic variables (only read by scripts, never by the server)
// - host OS variables the server never configures
const ALLOWLISTED = new Set([
  'HOME',
  'LOCALAPPDATA',
  'PROGRAMFILES',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'BASH_PATH',
  'CODEX_HOME',
  'OPENCLAW_CLI',
  'OPENCLAW_RUNTIME_DIR',
  'OPENCLAW_SERVICE_MARKER',
  'CHROME_PATH',
  'PI_LIVE_PROMPT',
  'PI_SKILL_ADMIN_ID',
  'PI_SKILL_LOGIN_MODE',
  'PI_SKILL_STATE_DIR',
  'PI_RUNTIME_TIMEOUT_MS',
  'PASSWORD_LOGIN_E2E_VERIFICATION',
  'PASSWORD_LOGIN_EVIDENCE_DIR',
  // Gateway-service internals (binary names / state dir; compose sets them).
  'TAILSCALE_BIN',
  'TAILSCALED_BIN',
  'TAILSCALE_STATE_ROOT',
]);

function isAllowlisted(name) {
  if (ALLOWLISTED.has(name)) return true;
  // Test-only / diagnostic namespaces (scripts only, never the server).
  if (/_TEST_|^TEST_|_TEST$/.test(name)) return true;
  if (name.startsWith('XIANYU_COPY_')) return true;
  if (name.endsWith('_EVIDENCE_DIR') || name.endsWith('_BASELINE')) return true;
  if (/^(PR14_|IM_TEST_|INVITE_TEST_|MANUAL_VERIFICATION_|CHAT_REFRESH_TEST|NATIVE_RECOVERY_TEST|RECORD_RETENTION_TEST|MODEL_PROVIDER_AUDIT_TEST|ACCOUNT_DELETE_|AUTOMATION_RECOVERY_TEST|PASSWORD_LOGIN_TEST)/.test(name)) return true;
  if (name === 'PORT' || name === 'HOST') return false; // server bind: documented
  return false;
}

async function collectFiles(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      await collectFiles(full, out);
    } else if (entry.isFile() && /\.(ts|tsx|mjs|js)$/.test(entry.name)) {
      if (entry.name.includes('.test.')) continue;
      out.push(full);
    }
  }
  return out;
}

test('.env.example documents every runtime environment variable', async () => {
  const example = await readFile(path.join(root, '.env.example'), 'utf8');
  const documented = new Set(
    [...example.matchAll(/^\s*#?\s*([A-Z][A-Z0-9_]+)\s*=/gm)].map((m) => m[1]),
  );

  const used = new Set();
  for (const dir of ['apps/api/src', 'apps/web/src', 'apps/tailscale-gateway/src']) {
    for (const file of await collectFiles(path.join(root, dir))) {
      const content = await readFile(file, 'utf8');
      // `process.env.X` and the config loader's bare `env.X`. The negative
      // lookbehind keeps `import.meta.env.PROD` (a Vite built-in, not a
      // configurable variable) out of the collection.
      for (const m of content.matchAll(/(?:process\.env|(?<![\w.])env)\.([A-Z][A-Z0-9_]+)/g)) used.add(m[1]);
      for (const m of content.matchAll(/import\.meta\.env\.(VITE_[A-Z0-9_]+)/g)) used.add(m[1]);
    }
  }
  for (const file of ['compose.prod.yml', 'docker-compose.yml']) {
    const content = await readFile(path.join(root, file), 'utf8');
    for (const m of content.matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)) used.add(m[1]);
  }

  const missing = [...used].filter((name) => !documented.has(name) && !isAllowlisted(name)).sort();
  assert.deepEqual(
    missing,
    [],
    `.env.example is missing runtime variables (add them, or allowlist test-only ones here): ${missing.join(', ')}`,
  );
});

test('API_KEY / PI_API_KEY naming is documented, not mixed', async () => {
  const example = await readFile(path.join(root, '.env.example'), 'utf8');
  for (const name of ['API_KEY', 'OPENAI_API_KEY', 'PI_API_KEY']) {
    assert.match(example, new RegExp(`^#?\\s*${name}=`, 'm'), `${name} must be listed in .env.example`);
  }
  assert.match(
    example,
    /API_KEY > OPENAI_API_KEY > PI_API_KEY/,
    '.env.example must state the alias priority order so the two namings are not mixed',
  );
  // No real secret may hide in the example: key lines must be empty or placeholders.
  for (const line of example.split('\n')) {
    const m = line.match(/^\s*(?:#\s*)?(API_KEY|OPENAI_API_KEY|PI_API_KEY|BACKUP_API_KEY|CREDENTIAL_ENCRYPTION_KEY)=(.*)$/);
    if (!m) continue;
    assert.ok(
      m[2].trim() === '' || /replace-with|placeholder|change-me/i.test(m[2]),
      `${m[1]} in .env.example must be empty or a placeholder, got: ${m[2].slice(0, 20)}…`,
    );
  }
});
