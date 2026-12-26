import { createHash } from 'node:crypto';
import type { ListingDraftRecord } from './domain.js';

/**
 * Stage 6 M2 — AI image generation (OVERALL_PLAN D-11, AUTO_LISTING_DESIGN
 * §3.3): OpenAI-compatible `images/generations`, cloud image model only.
 * No local ComfyUI: the server runs in the cloud and cannot reach
 * 127.0.0.1:8188 on Zoe's home PC, and the repo has no ComfyUI integration.
 *
 * Wire shape (OpenAI API reference, verified 2026-12-26):
 *   POST {baseUrl}/images/generations
 *   { model, prompt, n: 1, size: "1024x1024", response_format: "b64_json" }
 *   -> { data: [{ b64_json, revised_prompt? }] }
 * Legacy providers may return `url` instead of `b64_json`; that URL is
 * downloaded (http/https only, 30 s, 10 MB cap) as a fallback.
 * GPT image models always return base64 and ignore response_format.
 */

export const IMAGE_GENERATION_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_GENERATION_DEFAULT_SIZE = '1024x1024';
export const IMAGE_GENERATION_DEFAULT_TIMEOUT_MS = 60_000;
export const IMAGE_GENERATION_MAX_IMAGES_PER_DRAFT = 6;
export const IMAGE_GENERATION_INITIAL_COUNT = 3;

export type ImageGenerationErrorCode =
  | 'IMAGE_PROVIDER_AUTH_FAILED'
  | 'IMAGE_PROVIDER_QUOTA_EXCEEDED'
  | 'IMAGE_PROVIDER_TIMEOUT'
  | 'IMAGE_PROVIDER_EMPTY'
  | 'IMAGE_PROVIDER_FAILED';

export class ImageGenerationError extends Error {
  constructor(readonly code: ImageGenerationErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = 'ImageGenerationError';
  }
}

export interface ImageProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export interface GeneratedImage {
  data: Buffer;
  mimeType: string;
  revisedPrompt?: string;
}

export interface ImageGenerationRequest {
  config: ImageProviderConfig;
  prompt: string;
  size?: string;
  fetchImpl?: typeof fetch;
}

function resolveImagesEndpoint(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim().replace(/\/+$/, ''));
  } catch {
    throw new ImageGenerationError('IMAGE_PROVIDER_FAILED', '图片模型 Base URL 无效');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ImageGenerationError('IMAGE_PROVIDER_FAILED', '图片模型 Base URL 无效');
  }
  return `${parsed.toString().replace(/\/+$/, '')}/images/generations`;
}

function mimeTypeFromBytes(data: Buffer): string {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 3 && data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (data.length >= 6 && (data.subarray(0, 6).toString('ascii') === 'GIF89a' || data.subarray(0, 6).toString('ascii') === 'GIF87a')) return 'image/gif';
  return 'image/png';
}

async function downloadImageUrl(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型返回了无效的图片地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型返回了无效的图片地址');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', `图片下载失败（HTTP ${response.status}）`, response.status);
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > IMAGE_GENERATION_MAX_BYTES) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型返回的图片为空或超过 10MB');
    return Buffer.from(arrayBuffer);
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error;
    if (controller.signal.aborted) throw new ImageGenerationError('IMAGE_PROVIDER_TIMEOUT', '图片下载超时，请重试');
    throw new ImageGenerationError('IMAGE_PROVIDER_FAILED', error instanceof Error ? error.message : '图片下载失败');
  } finally {
    clearTimeout(timeout);
  }
}

/** One image generation call. Throws ImageGenerationError with a mapped code; never returns empty bytes. */
export async function generateImage(input: ImageGenerationRequest): Promise<GeneratedImage> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '生图提示词为空');
  const timeoutMs = Number.isFinite(input.config.timeoutMs) && (input.config.timeoutMs ?? 0) > 0
    ? Math.min(Math.max(Math.trunc(input.config.timeoutMs!), 10_000), 120_000)
    : IMAGE_GENERATION_DEFAULT_TIMEOUT_MS;
  const endpoint = resolveImagesEndpoint(input.config.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${input.config.apiKey}` },
      body: JSON.stringify({ model: input.config.model, prompt, n: 1, size: input.size ?? IMAGE_GENERATION_DEFAULT_SIZE, response_format: 'b64_json' }),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new ImageGenerationError('IMAGE_PROVIDER_TIMEOUT', `图片模型 ${timeoutMs / 1000} 秒内无响应，请重试`);
    throw new ImageGenerationError('IMAGE_PROVIDER_FAILED', error instanceof Error ? error.message : '图片模型请求失败');
  } finally {
    clearTimeout(timeout);
  }
  if (response.status === 401 || response.status === 403) throw new ImageGenerationError('IMAGE_PROVIDER_AUTH_FAILED', '图片模型鉴权失败，请检查 API Key 是否正确', response.status);
  if (response.status === 429) throw new ImageGenerationError('IMAGE_PROVIDER_QUOTA_EXCEEDED', '图片模型配额不足或请求过于频繁，请稍后再试', 429);
  if (!response.ok) throw new ImageGenerationError('IMAGE_PROVIDER_FAILED', `图片模型返回 HTTP ${response.status}`, response.status);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型返回了无法解析的结果');
  }
  const first = (payload as { data?: Array<{ b64_json?: unknown; url?: unknown; revised_prompt?: unknown }> })?.data?.[0];
  if (!first) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型未返回图片，请重试');
  const revisedPrompt = typeof first.revised_prompt === 'string' && first.revised_prompt.trim() ? first.revised_prompt.trim() : undefined;
  if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
    const data = Buffer.from(first.b64_json.replace(/\s+/g, ''), 'base64');
    if (data.length === 0 || data.length > IMAGE_GENERATION_MAX_BYTES) throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型返回的图片为空或超过 10MB');
    return { data, mimeType: mimeTypeFromBytes(data), revisedPrompt };
  }
  if (typeof first.url === 'string' && first.url.trim()) {
    const data = await downloadImageUrl(first.url.trim(), fetchImpl, Math.min(timeoutMs, 30_000));
    return { data, mimeType: mimeTypeFromBytes(data), revisedPrompt };
  }
  throw new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型未返回图片，请重试');
}

/**
 * Build the image prompts for a draft. The copy model may return
 * `imagePrompts[]` (system prompt asks for it); otherwise fall back to
 * prompts derived from the draft facts — never from invented attributes.
 * The first prompt is the cover (main) image; the rest are detail shots.
 * Returns at most `count` prompts.
 */
export function buildImagePrompts(draft: ListingDraftRecord, generated: Record<string, unknown>, count = IMAGE_GENERATION_INITIAL_COUNT): string[] {
  const fromModel = (Array.isArray(generated.imagePrompts) ? generated.imagePrompts : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, count);
  if (fromModel.length > 0) return fromModel;
  const subject = [draft.prompt.name, draft.title].map((value) => value?.trim()).find(Boolean)
    ?? draft.prompt.promptText.trim().slice(0, 120);
  const condition = draft.prompt.condition?.trim();
  const base = `Studio product photo of ${subject}${condition ? `, ${condition}` : ''}, clean plain light background, e-commerce listing photo, centered, natural lighting, no text, no watermark, no people`;
  const prompts = [
    `${base}, front three-quarter view, full product in frame`,
    `${base}, close-up detail shot showing material and craftsmanship`,
    `${base}, product with its accessories and packaging arranged beside it`,
  ];
  return prompts.slice(0, Math.max(1, count));
}

/** True when the condition is anything other than brand-new ("全新…"). AI images must never hide wear on such items. */
export function isNonNewCondition(condition: string | undefined): boolean {
  const value = condition?.trim() ?? '';
  if (!value) return false;
  return !value.startsWith('全新');
}

export function imageGenerationChecksum(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
