import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';

test('account alert webhook accepts only HTTP(S) URLs and has a bounded timeout', () => {
  const configured = loadConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgres://x/y', ACCOUNT_ALERT_WEBHOOK_URL: 'https://alerts.example.test/hook', ACCOUNT_ALERT_WEBHOOK_TIMEOUT_MS: '2500' });
  assert.equal(configured.accountAlertWebhookUrl, 'https://alerts.example.test/hook');
  assert.equal(configured.accountAlertWebhookTimeoutMs, 2500);
  const rejected = loadConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgres://x/y', ACCOUNT_ALERT_WEBHOOK_URL: 'file:///tmp/hook' });
  assert.equal(rejected.accountAlertWebhookUrl, undefined);
});
