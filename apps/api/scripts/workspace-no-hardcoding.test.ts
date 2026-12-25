import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(scriptDir, '..');
const repoRoot = resolve(apiRoot, '../..');

const piRuntimeSource = readFileSync(resolve(apiRoot, 'src/pi-runtime.ts'), 'utf8');
const workspaceContextSource = readFileSync(resolve(apiRoot, 'src/workspace-context.ts'), 'utf8');
const workspaceToolPlansSource = readFileSync(resolve(apiRoot, 'src/workspace-tool-plans.ts'), 'utf8');
const agentsMdSource = readFileSync(resolve(repoRoot, 'AGENTS.md'), 'utf8');
const prChecksSource = readFileSync(resolve(repoRoot, '.github/workflows/pr-checks.yml'), 'utf8');

function extractConstBlock(source: string, constName: string): string {
  const start = source.indexOf(`const ${constName}`);
  assert.notEqual(start, -1, `Expected ${constName} to exist`);
  const end = source.indexOf(';', start);
  assert.notEqual(end, -1, `Expected ${constName} declaration to terminate with ;`);
  return source.slice(start, end + 1);
}

test('WORKSPACE_AGENT_SYSTEM_PROMPT must not hardcode tool names, skill commands, or fixed workflows', () => {
  const promptBlock = extractConstBlock(piRuntimeSource, 'WORKSPACE_AGENT_SYSTEM_PROMPT');
  const forbiddenTokens = [
    'workspace_product_search',
    'workspace_prepare_write',
    'workspace_read',
    'workspace_analytics',
    'workspace_platform_read',
    'pi_skill_login',
    'pi_skill_install',
    'pi_skill_exec',
    'pi_skill_catalog',
    'pi_skill_read',
    'pi_skill_search',
    'SKILL.md',
    'filePath',
    'productId',
    'shareUrl',
    '夸克',
    'quark',
  ];
  for (const token of forbiddenTokens) {
    assert.equal(
      promptBlock.includes(token),
      false,
      `WORKSPACE_AGENT_SYSTEM_PROMPT must not hardcode "${token}"`,
    );
  }
});

test('Planner and revision logic in workspace-context.ts must not hardcode static timeouts, step caps, or replan caps', () => {
  assert.equal(
    /AbortSignal\.timeout\(\s*\d/.test(workspaceContextSource),
    false,
    'workspace-context.ts must not hardcode AbortSignal.timeout(<number>) in planner calls',
  );
  assert.equal(
    /const\s+MAX_WORKSPACE_PLAN_STEPS\s*=/.test(workspaceContextSource),
    false,
    'workspace-context.ts must not hardcode a static MAX_WORKSPACE_PLAN_STEPS cap',
  );
  assert.equal(
    /\(plan\.replanCount\s*\?\?\s*0\)\s*>=\s*\d+/.test(workspaceContextSource),
    false,
    'workspace-context.ts must not hardcode a static replanCount numeric cap',
  );
});

test('PiRuntimeAdapter must not enforce hardcoded static tool-round or skill no-progress caps by default', () => {
  assert.equal(
    /const\s+DEFAULT_PI_MAX_TOOL_ROUNDS\s*=\s*\d+/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not hardcode a numeric DEFAULT_PI_MAX_TOOL_ROUNDS cap',
  );
  assert.equal(
    /const\s+SKILL_NO_PROGRESS_LIMIT\s*=\s*\d+/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not hardcode a numeric SKILL_NO_PROGRESS_LIMIT cap',
  );
  assert.equal(
    /stepCorrectionAttempts/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not hardcode step-level mismatch retry counters',
  );
  assert.equal(
    /isHelpInspection|--help/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not hardcode --help flag inspection rules for plan advancement',
  );
  assert.equal(
    /scopedStepTools/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not hide tools from the Agent via per-step tool-hiding',
  );
  assert.equal(
    /handleInstruction/.test(piRuntimeSource),
    false,
    'pi-runtime.ts must not contain legacy regex skillManager.handleInstruction interception',
  );
  const piSkillsSource = readFileSync(resolve(repoRoot, 'apps/api/src/pi-skills.ts'), 'utf8');
  assert.equal(
    /async\s+handleInstruction\s*\(/.test(piSkillsSource),
    false,
    'pi-skills.ts must not define legacy regex handleInstruction interception',
  );
});

test('Tool plan contracts must support all coupon purposes and generic pi_skill_exec commands without Quark-only lock-in', () => {
  assert.equal(
    /purpose:\s*stringSchema\(\{\s*enum:\s*\['api'\]\s*\}\)/.test(workspaceToolPlansSource),
    false,
    'coupon_create plan must not hardcode purpose to only ["api"]',
  );
  assert.equal(
    /inputFacts:\s*\['shareUrl'\]/.test(workspaceToolPlansSource),
    false,
    'coupon_create plan must not hardcode shareUrl as a mandatory inputFact',
  );
  const piSkillExecStart = workspaceToolPlansSource.indexOf('export const piSkillExecPlan');
  assert.notEqual(piSkillExecStart, -1, 'piSkillExecPlan must exist');
  const piSkillExecEnd = workspaceToolPlansSource.indexOf('};', piSkillExecStart);
  const piSkillExecBlock = workspaceToolPlansSource.slice(piSkillExecStart, piSkillExecEnd + 2);
  assert.equal(
    piSkillExecBlock.includes('default:'),
    true,
    'piSkillExecPlan must include a generic default variant so any installed skill command can execute autonomously',
  );
  assert.equal(
    /maximum\s*:\s*\d+/.test(workspaceToolPlansSource),
    false,
    'workspace-tool-plans.ts must not hardcode static maximum caps that abort runs on pagination/limit arguments',
  );
});

test('Zero-hardcoding policy is persisted in AGENTS.md and enforced in PR CI workflow', () => {
  assert.equal(agentsMdSource.includes('Workspace 零硬编码铁律'), true, 'AGENTS.md must document Workspace 零硬编码铁律');
  assert.equal(prChecksSource.includes('test:workspace-no-hardcoding'), true, 'pr-checks.yml must run test:workspace-no-hardcoding');
});
