import { describe, expect, it } from 'vitest';
import { createMessagesApi } from './api';
import type { MessageVM } from './types';

const sentImage: MessageVM = {
  messageId: 'm-image',
  conversationId: 'c-1',
  accountId: 'a-1',
  direction: 'outbound',
  senderRole: 'agent',
  bodyType: 'image',
  bodyRef: 'https://cdn.example.com/chat/image.png',
  redactionState: 'visible',
  status: 'created',
  createdAt: '2026-09-20T08:00:00.000Z',
  riskFlags: [],
  handlingMode: 'human',
};

describe('messages API media contract', () => {
  it('leaves first-page conversation refresh mode to the server background policy', async () => {
    let capturedPath = '';
    const api = createMessagesApi({
      get: async <T>(path: string) => { capturedPath = path; return { data: { items: [], hasMore: false } } as unknown as T; },
    });
    await api.listConversations({ accountId: 'a-1', limit: 50 });
    expect(capturedPath).not.toContain('refreshExternal=');
  });

  it('can read the local conversation index without refreshing Xianyu', async () => {
    let capturedPath = '';
    const api = createMessagesApi({
      get: async <T>(path: string) => { capturedPath = path; return { data: { items: [], hasMore: false } } as unknown as T; },
    });
    await api.listConversations({ accountId: 'a-1', limit: 50, refreshExternal: false });
    expect(capturedPath).toContain('/api/v1/conversations?');
    expect(capturedPath).toContain('refreshExternal=false');
  });

  it('posts a conversation read receipt after opening the timeline', async () => {
    let capturedPath = '';
    const api = createMessagesApi({
      get: async <T>() => ({ data: null } as unknown as T),
      post: async <T>(path: string) => { capturedPath = path; return { data: { conversationId: 'c-1', accountId: 'a-1', buyerRef: 'b-1', unreadCount: 0 } } as unknown as T; },
    });
    const result = await api.markConversationRead?.({ accountId: 'a-1', conversationId: 'c-1' });
    expect(result?.conversationId).toBe('c-1');
    expect(result?.unreadCount).toBe(0);
    expect(capturedPath).toBe('/api/v1/conversations/c-1/read');
  });

  it('passes the opaque history cursor for older-message pagination', async () => {
    let capturedPath = '';
    const api = createMessagesApi({
      get: async <T>(path: string) => { capturedPath = path; return { data: { items: [], hasMore: false, latestCursor: 4, hasMoreHistory: false } } as unknown as T; },
    });
    const result = await api.listMessages({ accountId: 'a-1', conversationId: 'c-1', beforeCursor: 'eyJmb28iOiJiYXIifQ', limit: 25 });
    expect(result.latestCursor).toBe(4);
    expect(capturedPath).toContain('beforeCursor=eyJmb28iOiJiYXIifQ');
    expect(capturedPath).toContain('limit=25');
  });

  it('can request a local-only timeline refresh for realtime reconciliation', async () => {
    let capturedPath = '';
    const api = createMessagesApi({
      get: async <T>(path: string) => { capturedPath = path; return { data: { items: [], hasMore: false, latestCursor: 4, hasMoreHistory: false } } as unknown as T; },
    });
    await api.listMessages({ accountId: 'a-1', conversationId: 'c-1', cursor: 4, refreshExternal: false });
    expect(capturedPath).toContain('cursor=4');
    expect(capturedPath).toContain('refreshExternal=false');
  });

  it('deletes a conversation through the DELETE endpoint', async () => {
    let capturedPath = '';
    let capturedMethod = '';
    const api = createMessagesApi({
      get: async <T>() => ({ data: null } as unknown as T),
      post: async <T>() => ({ data: null } as unknown as T),
      delete: async <T>(path: string) => { capturedPath = path; capturedMethod = 'DELETE'; return { data: { conversationId: 'c-1', accountId: 'a-1', buyerRef: 'b-1', unreadCount: 0 } } as unknown as T; },
    });
    const result = await api.deleteConversation?.({ accountId: 'a-1', conversationId: 'c-1' });
    expect(result?.conversationId).toBe('c-1');
    expect(capturedPath).toBe('/api/v1/conversations/c-1');
    expect(capturedMethod).toBe('DELETE');
  });

  it('syncs deleted state through the sync-deleted endpoint', async () => {
    let capturedPath = '';
    let capturedBody: unknown;
    const api = createMessagesApi({
      get: async <T>() => ({ data: null } as unknown as T),
      post: async <T>(path: string, body?: unknown) => { capturedPath = path; capturedBody = body; return { data: { accountId: 'a-1', checked: 3, missing: 1, deleted: 0, deletedConversationIds: [] } } as unknown as T; },
    });
    const result = await api.syncDeletedConversations?.({ accountId: 'a-1' });
    expect(result).toEqual({ accountId: 'a-1', checked: 3, missing: 1, deleted: 0, deletedConversationIds: [] });
    expect(capturedPath).toBe('/api/v1/conversations/sync-deleted');
    expect(capturedBody).toEqual({ accountId: 'a-1' });
  });

  it('posts a multipart image payload without forcing JSON headers', async () => {
    let capturedPath = '';
    let capturedBody: unknown;
    let capturedHeaders: HeadersInit | undefined;
    const api = createMessagesApi({
      get: async <T>() => ({ data: null } as unknown as T),
      post: async <T>(path: string, body?: unknown, init?: RequestInit) => {
        capturedPath = path;
        capturedBody = body;
        capturedHeaders = init?.headers;
        return { data: sentImage } as unknown as T;
      },
    });
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'preview.png', { type: 'image/png' });
    const result = await api.sendImage({ accountId: 'a-1', conversationId: 'c-1', file, idempotencyKey: 'image-1' });

    expect(result).toEqual(sentImage);
    expect(capturedPath).toBe('/api/v1/conversations/c-1/images');
    expect(capturedBody).toBeInstanceOf(FormData);
    expect((capturedBody as FormData).get('image')).toBeInstanceOf(File);
    expect((capturedBody as FormData).get('image')).toMatchObject({ name: 'preview.png', type: 'image/png' });
    expect(new Headers(capturedHeaders).get('Idempotency-Key')).toBe('image-1');
    expect(new Headers(capturedHeaders).has('Content-Type')).toBe(false);
  });

  it('lists deleted conversations and restores one through the recycle bin routes (stage 3 D-18)', async () => {
    const deleted = { conversationId: 'c-9', accountId: 'a-1', buyerRef: 'b-9', buyerDisplayName: '买家九', unreadCount: 0, handlingMode: 'human', version: 2, deletedAt: '2026-09-20T08:00:00.000Z', createdAt: '2026-09-19T08:00:00.000Z', updatedAt: '2026-09-20T08:00:00.000Z' };
    let capturedGet = '';
    let capturedPost = '';
    const api = createMessagesApi({
      get: async <T>(path: string) => { capturedGet = path; return { data: { items: [deleted], hasMore: false } } as unknown as T; },
      post: async <T>(path: string) => { capturedPost = path; return { data: { ...deleted, deletedAt: undefined } } as unknown as T; },
    });
    const list = await api.listDeletedConversations?.({ accountId: 'a-1' });
    expect(capturedGet).toBe('/api/v1/conversations/deleted?accountId=a-1&limit=50');
    expect(list?.items[0]).toMatchObject({ conversationId: 'c-9', deletedAt: '2026-09-20T08:00:00.000Z' });
    const restored = await api.restoreConversation?.({ accountId: 'a-1', conversationId: 'c-9' });
    expect(capturedPost).toBe('/api/v1/conversations/c-9/restore');
    expect(restored?.conversationId).toBe('c-9');
  });
});
