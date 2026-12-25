import type { ConversationVM, MessageVM, RealtimeEvent, SyncDeletedConversationsResult } from './types';

export type { SyncDeletedConversationsResult } from './types';

interface Envelope<T> { data?: T; }

export interface MessagesApi {
  listConversations(input: { accountId: string; cursor?: string; limit?: number; refreshExternal?: boolean }): Promise<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }>;
  listMessages(input: { accountId: string; conversationId: string; cursor?: number; beforeCursor?: string; limit?: number; refreshExternal?: boolean }): Promise<{ items: MessageVM[]; nextCursor?: number; hasMore: boolean; latestCursor: number; hasMoreHistory: boolean; historyCursor?: string }>;
  markConversationRead?(input: { accountId: string; conversationId: string }): Promise<ConversationVM>;
  /** Soft-delete a conversation on this platform only; the Xianyu side is untouched. */
  deleteConversation?(input: { accountId: string; conversationId: string }): Promise<ConversationVM>;
  /** Soft-deleted conversations, newest first — the recycle bin. */
  listDeletedConversations?(input: { accountId: string; cursor?: string; limit?: number }): Promise<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }>;
  /** Manually restore a soft-deleted conversation back to the list. */
  restoreConversation?(input: { accountId: string; conversationId: string }): Promise<ConversationVM>;
  /** Compare the local index against the remote Xianyu list and soft-delete what is gone. */
  syncDeletedConversations?(input: { accountId: string }): Promise<SyncDeletedConversationsResult>;
  sendMessage(input: { accountId: string; conversationId: string; text: string; idempotencyKey: string }): Promise<MessageVM>;
  sendImage(input: { accountId: string; conversationId: string; file: File; idempotencyKey: string }): Promise<MessageVM>;
  openRealtime(input: { accountId: string; conversationId: string; cursor: number; onEvent: (event: RealtimeEvent) => void; onOpen?: () => void; onClose?: () => void; onError?: () => void }): { close: () => void };
}

export function createMessagesApi(input: { get: <T>(path: string) => Promise<T>; post?: <T>(path: string, body?: unknown, init?: RequestInit) => Promise<T>; delete?: <T>(path: string, init?: RequestInit) => Promise<T>; baseUrl?: string }): MessagesApi {
  return {
    async listConversations(query) {
      const params = new URLSearchParams({ accountId: query.accountId, limit: String(query.limit ?? 50) });
      if (query.cursor !== undefined) params.set('cursor', String(query.cursor));
      if (query.refreshExternal !== undefined) params.set('refreshExternal', String(query.refreshExternal));
      const payload = await input.get<Envelope<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }>>(`/api/v1/conversations?${params.toString()}`);
      return payload.data ?? { items: [], hasMore: false };
    },
    async listMessages(query) {
      const params = new URLSearchParams({ limit: String(query.limit ?? 100) });
      if (query.cursor !== undefined) params.set('cursor', String(query.cursor));
      if (query.beforeCursor !== undefined) params.set('beforeCursor', query.beforeCursor);
      if (query.refreshExternal !== undefined) params.set('refreshExternal', String(query.refreshExternal));
      const payload = await input.get<Envelope<{ items: MessageVM[]; nextCursor?: number; hasMore: boolean; latestCursor: number; hasMoreHistory: boolean; historyCursor?: string }>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}/messages?${params.toString()}`);
      return payload.data ?? { items: [], hasMore: false, latestCursor: 0, hasMoreHistory: false };
    },
    async markConversationRead(query) {
      if (!input.post) throw new Error('messages read api unavailable');
      const payload = await input.post<Envelope<ConversationVM>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}/read`, {});
      if (!payload.data) throw new Error('conversation read returned no data');
      return payload.data;
    },
    async deleteConversation(query) {
      if (!input.delete) throw new Error('messages delete api unavailable');
      const payload = await input.delete<Envelope<ConversationVM>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}`);
      if (!payload.data) throw new Error('conversation delete returned no data');
      return payload.data;
    },
    async listDeletedConversations(query) {
      const params = new URLSearchParams({ accountId: query.accountId, limit: String(query.limit ?? 50) });
      if (query.cursor !== undefined) params.set('cursor', String(query.cursor));
      const payload = await input.get<Envelope<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }>>(`/api/v1/conversations/deleted?${params.toString()}`);
      return payload.data ?? { items: [], hasMore: false };
    },
    async restoreConversation(query) {
      if (!input.post) throw new Error('messages restore api unavailable');
      const payload = await input.post<Envelope<ConversationVM>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}/restore`, {});
      if (!payload.data) throw new Error('conversation restore returned no data');
      return payload.data;
    },
    async syncDeletedConversations(query) {
      if (!input.post) throw new Error('messages sync api unavailable');
      const payload = await input.post<Envelope<SyncDeletedConversationsResult>>('/api/v1/conversations/sync-deleted', { accountId: query.accountId });
      if (!payload.data) throw new Error('conversation sync returned no data');
      return payload.data;
    },
    async sendMessage(query) {
      if (!input.post) throw new Error('messages send api unavailable');
      const payload = await input.post<Envelope<MessageVM>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}/messages`, { text: query.text }, { headers: { 'Idempotency-Key': query.idempotencyKey } });
      if (!payload.data) throw new Error('message send returned no data');
      return payload.data;
    },
    async sendImage(query) {
      if (!input.post) throw new Error('messages send api unavailable');
      const form = new FormData();
      form.set('image', query.file);
      const payload = await input.post<Envelope<MessageVM>>(`/api/v1/conversations/${encodeURIComponent(query.conversationId)}/images`, form, { headers: { 'Idempotency-Key': query.idempotencyKey } });
      if (!payload.data) throw new Error('image send returned no data');
      return payload.data;
    },
    openRealtime(query) {
      const socket = new WebSocket(toWebSocketUrl(input.baseUrl, `/api/v1/conversations/${encodeURIComponent(query.conversationId)}/events?cursor=${encodeURIComponent(String(query.cursor))}`));
      socket.addEventListener('open', () => query.onOpen?.());
      socket.addEventListener('message', (event) => {
        try {
          const parsed: unknown = JSON.parse(String(event.data));
          // The API currently sends the event directly. Accept the common
          // `{ event: ... }` envelope as well so a reverse proxy or realtime
          // bridge cannot silently turn live messages into no-ops.
          const candidate = isRecord(parsed) && isRecord(parsed.event) ? parsed.event : parsed;
          if (!isRealtimeEvent(candidate)) { query.onError?.(); return; }
          query.onEvent(candidate);
        } catch { query.onError?.(); }
      });
      socket.addEventListener('error', () => query.onError?.());
      socket.addEventListener('close', () => query.onClose?.());
      return { close: () => socket.close() };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isRealtimeEvent(value: unknown): value is RealtimeEvent {
  if (!isRecord(value)) return false;
  return typeof value.eventId === 'string'
    && typeof value.conversationId === 'string'
    && typeof value.accountId === 'string'
    && Number.isFinite(value.cursor)
    && typeof value.type === 'string'
    && typeof value.payload === 'object'
    && value.payload !== null;
}

function toWebSocketUrl(baseUrl: string | undefined, path: string): string {
  const resolved = baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8080');
  const url = new URL(path, resolved);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}
