import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { resolveAutoReplyAgentConfig, type AutoReplyAgentRuntimeConfig } from './auto-reply-agent-config.js';
import { resolveAutoReplyMaxMessageAgeSeconds } from './auto-reply-freshness.js';
import { DEFAULT_PI_PROVIDER, DEFAULT_PI_WIRE_API, type ModelWireApi } from './pi-runtime.js';
import { resolveProductAutomationLiveConfig, type ProductAutomationExecutionMode } from './product-automation-live-gate.js';
import { resolveAutoReplyRepairMode, type AutoReplyRepairMode } from './auto-reply-repair-config.js';
import { DEFAULT_CREDENTIAL_ENCRYPTION_KEY } from './credential-crypto.js';
import type { XianyuVerificationBrowserMode } from './xianyu-verification-browser.js';
import type { XianyuSliderMode } from './xianyu-slider-solver.js';

export type AgentRuntimeMode = 'pi' | 'in-process';
export type AutoReplySendMode = 'simulate' | 'live';

export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl?: string;
  redisUrl?: string;
  cookieSecure: boolean;
  allowInMemory: boolean;
  modelProviderFailoverV2: boolean;
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  xianyuQrMode: 'real' | 'stub';
  xianyuPasswordLoginEnabled?: boolean;
  xianyuVerificationBrowserMode: XianyuVerificationBrowserMode;
  xianyuVerificationSliderMode: XianyuSliderMode;
  xianyuVerificationSliderMaxRetries: number;
  xianyuVerificationBrowserHeadless: boolean;
  xianyuVerificationBrowserExecutablePath?: string;
  xianyuVerificationBrowserUserDataDir?: string;
  xianyuVerificationBrowserMaxWaitMs: number;
  xianyuVerificationRemoteEnabled?: boolean;
  xianyuVerificationNativeEnabled?: boolean;
  xianyuVerificationRemoteAccounts?: string[];
  xianyuVerificationRemoteAdmins?: string[];
  webSocketAllowedOrigins: string[];
  agentRuntime: AgentRuntimeMode;
  modelApiKey?: string;
  modelBaseUrl?: string;
  modelName?: string;
  modelProvider?: string;
  modelWireApi?: ModelWireApi;
  modelTimeoutMs: number;
  piSkillRoot: string;
  autoReplyModelEnabled?: boolean;
  /** Shared buyer allowlist used by Auto Reply and product automation. */
  autoReplyAgent?: AutoReplyAgentRuntimeConfig;
  credentialEncryptionKey: string;
  /** True when CREDENTIAL_ENCRYPTION_KEY was explicitly set (non-empty). */
  credentialEncryptionKeyConfigured: boolean;
  /** True when the legacy default-key dual-read fallback is enabled (stage 1). */
  credentialLegacyFallbackEnabled: boolean;
  imOwnerSecret?: string;
  objectStorageEndpoint: string;
  objectStoragePublicEndpoint?: string;
  objectStorageAccessKey: string;
  objectStorageSecretKey: string;
  objectStorageBucket: string;
  objectStorageRegion: string;
  autoReplySendMode?: AutoReplySendMode;
  autoReplyMaxMessageAgeSeconds: number;
  /** Stage 7 D-18: message retention window in days (default 180, clamped 1–3650 in MessageRetentionService). */
  messageRetentionDays: number;
  buyerAllowlist?: string[];
  /** Product automation external writes remain blocked until all live gates pass. */
  productAutomationExecutionMode: ProductAutomationExecutionMode;
  productAutomationLiveConfirmed: boolean;
  autoReplyRepairMode?: AutoReplyRepairMode;
  autoReplyPolicyJson?: string;
  /** Seed the built-in versioned repair policy when no account policy exists. */
  autoReplyPolicyBootstrapDefault?: boolean;
  autoReplyOutcomeReviewWorkerEnabled: boolean;
  autoReplyOutcomeReviewWorkerPollMs: number;
  autoReplyOutcomeReviewWorkerBatchSize: number;
  autoReplyOutcomeReviewWorkerLeaseSeconds: number;
  accountProxyAllowLoopback?: boolean;
  accountProxyAllowedCidrs?: string[];
  accountProxyAllowedHosts?: string[];
  accountProxyTestIpUrls?: string[];
  accountProxyTestXianyuUrl?: string;
  tailscaleGatewayUrl?: string;
  tailscaleGatewayToken?: string;
  tailscaleGatewayProxyHost?: string;
  tailscaleGatewaySocksPort?: number;
}

export const DEFAULT_DATABASE_URL = 'postgres://xianyu:xianyu_dev_only@127.0.0.1:5432/xianyu_agent';
export const DEFAULT_REDIS_URL = 'redis://127.0.0.1:6379';

function asBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) loadLocalEnvFile();
  const modelApiKey = firstDefined(env.API_KEY, env.OPENAI_API_KEY, env.PI_API_KEY);
  const modelBaseUrl = firstDefined(env.BASE_URL, env.OPENAI_BASE_URL, env.PI_BASE_URL);
  const modelName = firstDefined(env.MODEL, env.OPENAI_MODEL, env.PI_MODEL);
  const modelProvider = firstDefined(env.MODEL_PROVIDER, env.OPENAI_PROVIDER, env.PI_PROVIDER) ?? DEFAULT_PI_PROVIDER;
  const modelWireApi = normalizeWireApi(firstDefined(env.WIRE_API, env.MODEL_WIRE_API));
  const autoReplySendMode: AutoReplySendMode = env.AUTO_REPLY_SEND_MODE?.trim().toLowerCase() === 'live' ? 'live' : 'simulate';
  const autoReplyRepairMode = resolveAutoReplyRepairMode(env.AUTO_REPLY_REPAIR_MODE);
  const autoReplyOutcomeReviewWorkerEnabled = asBoolean(env.AUTO_REPLY_OUTCOME_REVIEW_WORKER_ENABLED, true);
  const buyerAllowlist = parseBuyerNames(env.AUTOMATION_BUYER_ALLOWLIST);
  const autoReplyAgent = resolveAutoReplyAgentConfig(env);
  const productAutomationLive = resolveProductAutomationLiveConfig(env, buyerAllowlist);
  const configuredRuntime = env.AGENT_RUNTIME?.trim().toLowerCase();
  const agentRuntime: AgentRuntimeMode = configuredRuntime === 'in-process'
    ? 'in-process'
    : configuredRuntime === 'pi' || Boolean(modelApiKey && modelBaseUrl && modelName)
      ? 'pi'
      : 'in-process';
  return {
    nodeEnv: env.NODE_ENV?.trim().toLowerCase() || 'development',
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8080),
    databaseUrl: env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
    redisUrl: env.REDIS_URL ?? DEFAULT_REDIS_URL,
    cookieSecure: asBoolean(env.COOKIE_SECURE, false),
    allowInMemory: asBoolean(env.ALLOW_IN_MEMORY, false),
    modelProviderFailoverV2: asBoolean(env.MODEL_PROVIDER_FAILOVER_V2, true),
    sessionIdleMs: Number(env.SESSION_IDLE_MINUTES ?? 30) * 60_000,
    sessionAbsoluteMs: Number(env.SESSION_ABSOLUTE_HOURS ?? 8) * 3_600_000,
    xianyuQrMode: env.XIANYU_QR_MODE === 'stub' ? 'stub' : 'real',
    xianyuPasswordLoginEnabled: asBoolean(env.XIANYU_PASSWORD_LOGIN_ENABLED, true),
    xianyuVerificationBrowserMode: normalizeVerificationBrowserMode(env.XIANYU_VERIFICATION_BROWSER_MODE),
    xianyuVerificationSliderMode: normalizeVerificationSliderMode(env.XIANYU_VERIFICATION_SLIDER_MODE),
    xianyuVerificationSliderMaxRetries: positiveInteger(env.XIANYU_VERIFICATION_SLIDER_MAX_RETRIES, 3),
    xianyuVerificationBrowserHeadless: asBoolean(env.XIANYU_VERIFICATION_BROWSER_HEADLESS, false),
    xianyuVerificationBrowserExecutablePath: env.XIANYU_VERIFICATION_BROWSER_EXECUTABLE?.trim() || undefined,
    xianyuVerificationBrowserUserDataDir: env.XIANYU_VERIFICATION_BROWSER_USER_DATA_DIR?.trim() || undefined,
    xianyuVerificationBrowserMaxWaitMs: positiveNumber(env.XIANYU_VERIFICATION_BROWSER_MAX_WAIT_MS, 3 * 60_000),
    xianyuVerificationRemoteEnabled: asBoolean(env.XIANYU_VERIFICATION_REMOTE_ENABLED, false),
    xianyuVerificationNativeEnabled: asBoolean(env.XIANYU_VERIFICATION_NATIVE_ENABLED, false),
    xianyuVerificationRemoteAccounts: (env.XIANYU_VERIFICATION_REMOTE_ACCOUNTS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    xianyuVerificationRemoteAdmins: (env.XIANYU_VERIFICATION_REMOTE_ADMINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    webSocketAllowedOrigins: (env.WS_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080').split(',').map((value) => value.trim()).filter(Boolean),
    agentRuntime,
    modelApiKey,
    modelBaseUrl,
    modelName,
    modelProvider,
    modelWireApi,
    modelTimeoutMs: positiveNumber(env.MODEL_TIMEOUT_MS, 60_000),
    piSkillRoot: resolve(env.PI_SKILL_ROOT?.trim() || resolve(homedir(), '.pi', 'skills')),
    autoReplyModelEnabled: asBoolean(env.AUTO_REPLY_MODEL_ENABLED, Boolean(modelApiKey && modelBaseUrl && modelName)),
    credentialEncryptionKey: env.CREDENTIAL_ENCRYPTION_KEY?.trim() || DEFAULT_CREDENTIAL_ENCRYPTION_KEY,
    credentialEncryptionKeyConfigured: Boolean(env.CREDENTIAL_ENCRYPTION_KEY?.trim()),
    credentialLegacyFallbackEnabled: env.CREDENTIAL_LEGACY_FALLBACK_ENABLED?.trim().toLowerCase() !== 'false',
    imOwnerSecret: env.XIANYU_IM_OWNER_SECRET?.trim() || undefined,
    objectStorageEndpoint: env.OBJECT_STORAGE_ENDPOINT?.trim() || 'http://127.0.0.1:19000',
    objectStoragePublicEndpoint: env.OBJECT_STORAGE_PUBLIC_ENDPOINT?.trim() || undefined,
    objectStorageAccessKey: env.OBJECT_STORAGE_ACCESS_KEY?.trim() || 'xianyu',
    objectStorageSecretKey: env.OBJECT_STORAGE_SECRET_KEY?.trim() || 'xianyu_dev_only',
    objectStorageBucket: env.OBJECT_STORAGE_BUCKET?.trim() || 'xianyu-assets',
    objectStorageRegion: env.OBJECT_STORAGE_REGION?.trim() || 'us-east-1',
    autoReplySendMode,
    autoReplyMaxMessageAgeSeconds: resolveAutoReplyMaxMessageAgeSeconds(env.AUTO_REPLY_MAX_MESSAGE_AGE_SECONDS),
    messageRetentionDays: positiveNumber(env.MESSAGE_RETENTION_DAYS, 180),
    buyerAllowlist,
    autoReplyRepairMode,
    autoReplyPolicyJson: env.AUTO_REPLY_POLICY_JSON?.trim() || undefined,
    autoReplyPolicyBootstrapDefault: asBoolean(env.AUTO_REPLY_POLICY_BOOTSTRAP_DEFAULT, true),
    autoReplyOutcomeReviewWorkerEnabled,
    autoReplyOutcomeReviewWorkerPollMs: positiveNumber(env.AUTO_REPLY_OUTCOME_REVIEW_WORKER_POLL_MS, 1_000),
    autoReplyOutcomeReviewWorkerBatchSize: positiveNumber(env.AUTO_REPLY_OUTCOME_REVIEW_WORKER_BATCH_SIZE, 10),
    autoReplyOutcomeReviewWorkerLeaseSeconds: positiveNumber(env.AUTO_REPLY_OUTCOME_REVIEW_WORKER_LEASE_SECONDS, 60),
    autoReplyAgent,
    productAutomationExecutionMode: productAutomationLive.executionMode,
    productAutomationLiveConfirmed: productAutomationLive.liveConfirmed,
    accountProxyAllowLoopback: asBoolean(env.ACCOUNT_PROXY_ALLOW_LOOPBACK, false),
    accountProxyAllowedCidrs: (env.ACCOUNT_PROXY_ALLOWED_CIDRS ?? '').split(',').map((v) => v.trim()).filter(Boolean),
    accountProxyAllowedHosts: (env.ACCOUNT_PROXY_ALLOWED_HOSTS ?? '').split(',').map((v) => v.trim()).filter(Boolean),
    accountProxyTestIpUrls: (env.ACCOUNT_PROXY_TEST_IP_URLS ?? 'https://myip.ipip.net/s,https://ifconfig.me/ip,https://api.ipify.org?format=json').split(',').map((v) => v.trim()).filter(Boolean),
    accountProxyTestXianyuUrl: env.ACCOUNT_PROXY_TEST_XIANYU_URL?.trim() || 'https://www.goofish.com/',
    tailscaleGatewayUrl: env.TAILSCALE_GATEWAY_URL?.trim() || undefined,
    tailscaleGatewayToken: env.TAILSCALE_GATEWAY_TOKEN?.trim() || undefined,
    tailscaleGatewayProxyHost: env.TAILSCALE_GATEWAY_PROXY_HOST?.trim() || undefined,
    tailscaleGatewaySocksPort: positiveNumber(env.TAILSCALE_GATEWAY_SOCKS_PORT, 18091),
  };
}

export const PRODUCTION_CREDENTIAL_KEY_ERROR =
  'CREDENTIAL_ENCRYPTION_KEY is not configured for production: set a private random value of at least 32 characters in the environment (see .env.example). The public default key must never be used in production.';
export const PRODUCTION_IM_OWNER_SECRET_ERROR =
  'XIANYU_IM_OWNER_SECRET is not configured for production: set a private random value of at least 32 characters in the environment (see .env.example). The IM owner RPC must not run unauthenticated in production.';

/**
 * Stage-1 production guard (P0-1 / D-01, D-03). Refuses to run in production
 * with the public default credential key or without an IM owner secret.
 * Development / test environments keep the previous behaviour so local
 * development and the test suite are not affected. Callers must exit(1)
 * when this throws at process startup.
 */
export function validateProductionConfig(config: AppConfig): void {
  if (config.nodeEnv !== 'production') return;
  if (!config.credentialEncryptionKeyConfigured || config.credentialEncryptionKey === DEFAULT_CREDENTIAL_ENCRYPTION_KEY) {
    throw new Error(PRODUCTION_CREDENTIAL_KEY_ERROR);
  }
  if (!config.imOwnerSecret) throw new Error(PRODUCTION_IM_OWNER_SECRET_ERROR);
}

/**
 * Resolves the IM owner RPC secret. An explicitly configured
 * XIANYU_IM_OWNER_SECRET always wins. In development it falls back to the
 * credential encryption key (the previous behaviour, deterministic across
 * the API and worker processes). In production there is no fallback:
 * validateProductionConfig rejects a missing secret before this is used.
 */
export function resolveImOwnerSecret(config: AppConfig): string {
  return config.imOwnerSecret ?? config.credentialEncryptionKey;
}

function normalizeWireApi(value: string | undefined): ModelWireApi {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'chat') return 'chat';
  if (normalized === 'responses') return 'responses';
  return DEFAULT_PI_WIRE_API;
}

function firstDefined(...values: Array<string | undefined>): string | undefined {
  return values.map((value) => value?.trim()).find((value): value is string => Boolean(value));
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function positiveIntegerOrUndefined(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizeVerificationBrowserMode(value: string | undefined): XianyuVerificationBrowserMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'launch') return normalized;
  return 'disabled';
}

function normalizeVerificationSliderMode(value: string | undefined): XianyuSliderMode {
  return value?.trim().toLowerCase() === 'auto' ? 'auto' : 'disabled';
}

function normalizeBuyerName(value: string): string | undefined {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
}

function parseBuyerNames(value: string | undefined): string[] {
  const raw = value?.trim();
  if (!raw) return [];
  const candidates: unknown[] = raw.startsWith('[')
    ? (() => {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    })()
    : raw.split(',');
  return [...new Set(candidates
    .filter((candidate): candidate is string => typeof candidate === 'string')
    .map(normalizeBuyerName)
    .filter((candidate): candidate is string => Boolean(candidate)))];
}

function loadLocalEnvFile(): void {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '..', '.env')];
  const filename = candidates.find((candidate) => existsSync(candidate));
  if (!filename || typeof process.loadEnvFile !== 'function') return;
  try { process.loadEnvFile(filename); } catch { /* malformed local env must not crash config discovery */ }
}
