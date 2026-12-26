#!/usr/bin/env node
/**
 * Stage 8 — log-redaction gate.
 *
 * Message body text (`messages.messages.body_text` / `bodyText`) must never
 * reach logs. A logging call that prints a message body is a violation and
 * fails this scan (exit 1). Business reads/writes of body text (SQL, store
 * methods, model prompts, API responses to the admin UI) are NOT violations
 * — only log output is scanned.
 *
 * Usage:
 *   node scripts/log-redaction-scan.mjs [--dir <path>]
 * Without --dir it scans the repository source trees. With --dir it scans
 * that directory recursively (used by the tests).
 *
 * Excluded on purpose: `SellerAgent/` is an archived prototype whose code
 * never runs in production; `node_modules/` and build output are not source;
 * `*.test.*` files are excluded because they hold message fixtures as string
 * literals (a test asserting on `'有货吗'` is not a log leak) — the gate
 * still covers every shipped script and source file, including smoke scripts.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

const SCAN_DIRS = [
  'apps/api/src',
  'apps/api/scripts',
  'scripts',
  'apps/web/src',
  'apps/tailscale-gateway/src',
];

const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js']);

// A logging call: console.* or a logger.* call.
const LOG_CALL = /\bconsole\.(log|info|warn|error|debug)\s*\(|\blogger\.(info|warn|error|debug)\s*\(/;
// Message-body identifiers. `bodyTextLength` (a length, not content) is not
// a violation, so the match requires a word boundary after `bodyText`.
const BODY_TEXT = /\bbodyText\b|\bbody_text\b|\binboundMessagePreview\b|\binbound_message_preview\b/;

function parseArgs(argv) {
  const args = { dir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir' && argv[i + 1]) args.dir = argv[i + 1];
  }
  return args;
}

async function collectFiles(dir, out) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      await collectFiles(full, out);
    } else if (entry.isFile() && SCAN_EXTENSIONS.has(path.extname(entry.name))) {
      // Test files hold message fixtures as string literals, not log output.
      if (entry.name.includes('.test.')) continue;
      out.push(full);
    }
  }
  return out;
}

// Join a logging statement that spans several lines: once a line opens a log
// call, keep appending lines until the parentheses balance out. A body-text
// identifier on any continuation line is still a violation.
function findViolationsInFile(relativePath, content) {
  const violations = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!LOG_CALL.test(line)) continue;
    let statement = line;
    let depth = 0;
    for (const ch of line) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
    }
    let j = i;
    while (depth > 0 && j + 1 < lines.length) {
      j += 1;
      statement += `\n${lines[j]}`;
      for (const ch of lines[j]) {
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
      }
    }
    if (BODY_TEXT.test(statement)) {
      violations.push({ file: relativePath, line: i + 1, statement: statement.trim().slice(0, 200) });
    }
    i = j;
  }
  return violations;
}

export async function scanDirectory(dir) {
  const files = await collectFiles(dir, []);
  const violations = [];
  for (const file of files) {
    const content = await readFile(file, 'utf8');
    violations.push(...findViolationsInFile(path.relative(repoRoot, file), content));
  }
  return violations;
}

const { dir } = parseArgs(process.argv.slice(2));
const targets = dir ? [path.resolve(dir)] : SCAN_DIRS.map((d) => path.join(repoRoot, d));

const violations = [];
for (const target of targets) {
  const st = await stat(target).catch(() => null);
  if (!st) continue;
  violations.push(...(await scanDirectory(target)));
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`LOG-REDACTION VIOLATION ${v.file}:${v.line}: ${v.statement}`);
  }
  console.error(
    `log-redaction scan FAILED: ${violations.length} logging call(s) print message body text. ` +
      'Log lengths / refs / statuses instead of content.',
  );
  process.exit(1);
}
console.log('log-redaction scan passed: no logging call prints message body text.');
