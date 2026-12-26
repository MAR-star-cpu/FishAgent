import type { ConversationDeletedReason, ConversationEventRecord, ConversationListQuery, ConversationRecord, ConversationTradeRole, ConversationTradeRoleSource, MessageListQuery, MessageRecord, Store } from './domain.js';
import { ServiceError } from './services.js';
import { decodeConversationCursor } from './conversation-cursor.js';
import { decodeMessageHistoryCursor } from './message-history-cursor.js';

/** Consecutive remote-missing syncs after which a conversation is soft-deleted. */
export const SYNC_DELETED_MISSING_THRESHOLD = 3;
/** Remote-missing grace period: a conversation missing longer than this is soft-deleted even before the count threshold. */
export const SYNC_DELETED_MISSING_GRACE_MS = 24 * 60 * 60 * 1000;

export type RemoteConversationRefsFetcher = (adminId: string, accountId: string) => Promise<string[] | undefined>;

export interface SyncDeletedConversationsResult {
  accountId: string;
  /** Local conversations with a remote ref that were compared. */
  checked: number;
  /** Conversations absent from the remote list in this sync (including the ones just deleted). */
  missing: number;
  /** Conversations soft-deleted by this sync. */
  deleted: number;
  deletedConversationIds: string[];
  /** Stage 7 B (observation mode): conversations that reached the delete threshold but were NOT deleted because markOnly was set. */
  wouldDelete?: number;
  wouldDeleteConversationIds?: string[];
  /** True when this run only marked (never deleted). */
  markOnly?: boolean;
}

export interface ConversationVM {
  conversationId: string;
  accountId: string;
  buyerRef: string;
  buyerDisplayName?: string;
  buyerAvatarUrl?: string;
  itemRef?: string;
  itemTitle?: string;
  itemImageUrl?: string;
  tradeRole: ConversationTradeRole;
  tradeRoleSource?: ConversationTradeRoleSource;
  tradeRoleItemRef?: string;
  itemSellerRef?: string;
  tradeRoleVerifiedAt?: string;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: string;
  handlingMode: 'ai' | 'human';
  version: number;
  deletedAt?: string;
  deletedReason?: ConversationDeletedReason;
  /** Stage 7 B: remote-missing marking, exposed so the frontend can show the mark state ("远端缺失 ×N 次") without a second query. */
  missingSince?: string;
  missingCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageVM {
  messageId: string;
  conversationId: string;
  accountId: string;
  direction: MessageRecord['direction'];
  senderRole: MessageRecord['senderRole'];
  bodyType: MessageRecord['bodyType'];
  bodyText?: string;
  bodyRef?: string;
  redactionState: MessageRecord['redactionState'];
  status: MessageRecord['status'];
  readState: 'read' | 'unread';
  readAt?: string;
  createdAt: string;
  externalMessageRef?: string;
  source?: MessageRecord['source'];
  orderRef?: string;
  productRef?: string;
  riskFlags: string[];
  handlingMode: MessageRecord['handlingMode'];
}

export interface RealtimeEventVM {
  eventId: string;
  conversationId: string;
  accountId: string;
  cursor: number;
  type: ConversationEventRecord['type'];
  occurredAt: string;
  traceId: string;
  payload: Record<string, unknown>;
}

type EventListener = (event: RealtimeEventVM) => void;

function toConversationVM(conversation: ConversationRecord): ConversationVM {
  return { conversationId: conversation.id, accountId: conversation.accountId, buyerRef: conversation.buyerRef, buyerDisplayName: conversation.buyerDisplayName, buyerAvatarUrl: conversation.buyerAvatarUrl, itemRef: conversation.itemRef, itemTitle: conversation.itemTitle, itemImageUrl: conversation.itemImageUrl, tradeRole: conversation.tradeRole ?? 'unknown', tradeRoleSource: conversation.tradeRoleSource, tradeRoleItemRef: conversation.tradeRoleItemRef, itemSellerRef: conversation.itemSellerRef, tradeRoleVerifiedAt: conversation.tradeRoleVerifiedAt, unreadCount: conversation.unreadCount, lastMessagePreview: conversation.lastMessagePreview, lastMessageAt: conversation.lastMessageAt, handlingMode: conversation.handlingMode, version: conversation.version, deletedAt: conversation.deletedAt, deletedReason: conversation.deletedReason, missingSince: conversation.missingSince, missingCount: conversation.missingCount, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt };
}

function toMessageVM(message: MessageRecord): MessageVM {
  return { messageId: message.id, conversationId: message.conversationId, accountId: message.accountId, direction: message.direction, senderRole: message.senderRole, bodyType: message.bodyType, bodyText: message.redactionState === 'visible' ? message.bodyText : undefined, bodyRef: message.bodyRef, redactionState: message.redactionState, status: message.status, readState: message.readStatus === 2 ? 'read' : 'unread', readAt: message.readAt, createdAt: message.createdAt, externalMessageRef: message.externalMessageRef, source: message.source, orderRef: message.orderRef, productRef: message.productRef, riskFlags: [...message.riskFlags], handlingMode: message.handlingMode };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toEventPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...payload };
  if (isRecord(normalized.message) && typeof normalized.message.messageId !== 'string' && typeof normalized.message.id === 'string') {
    normalized.message = toMessageVM(normalized.message as unknown as MessageRecord);
  }
  if (isRecord(normalized.conversation) && typeof normalized.conversation.conversationId !== 'string' && typeof normalized.conversation.id === 'string') {
    normalized.conversation = toConversationVM(normalized.conversation as unknown as ConversationRecord);
  }
  return normalized;
}

function toEventView(event: ConversationEventRecord): RealtimeEventVM {
  return { eventId: event.eventId, conversationId: event.conversationId, accountId: event.accountId, cursor: event.cursor, type: event.type, occurredAt: event.occurredAt, traceId: event.traceId, payload: toEventPayload(event.payload) };
}

export class MessageRealtimeHub {
  private readonly listeners = new Map<string, Set<EventListener>>();
  private readonly seenEventIds = new Map<string, number>();
  private readonly seenEventLimit = 5000;

  subscribe(conversationId: string, listener: EventListener): () => void {
    const listeners = this.listeners.get(conversationId) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(conversationId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(conversationId);
    };
  }

  publish(event: ConversationEventRecord): void {
    if (this.seenEventIds.has(event.eventId)) return;
    this.seenEventIds.set(event.eventId, Date.now());
    if (this.seenEventIds.size > this.seenEventLimit) {
      const oldest = this.seenEventIds.keys().next().value;
      if (oldest) this.seenEventIds.delete(oldest);
    }
    const listeners = this.listeners.get(event.conversationId);
    if (!listeners) return;
    const view = toEventView(event);
    for (const listener of listeners) {
      try { listener(view); } catch { /* one stale subscriber must not break the publish loop */ }
    }
  }

}

export class MessageService {
  constructor(
    private readonly store: Store,
    private readonly audit: (input: { actorId: string; action: string; targetRef?: string; requestId: string; traceId: string; payload: unknown; accountId?: string }) => Promise<string>,
    readonly realtime = new MessageRealtimeHub(),
    private readonly publishExternal?: (event: ConversationEventRecord) => Promise<void> | void,
    private readonly listRemoteConversationRefs?: RemoteConversationRefsFetcher,
  ) {}

  async listConversations(adminId: string, query: ConversationListQuery): Promise<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }> {
    if (query.accountId && !(await this.store.hasAccountScope(adminId, query.accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    this.validateLimit(query.limit, 100);
    if (query.cursor !== undefined && !decodeConversationCursor(query.cursor)) throw new ServiceError(422, 'VALIDATION_FAILED', 'cursor is invalid');
    const result = await this.store.listConversations(adminId, query);
    return { ...result, items: result.items.map((conversation) => this.toConversationView(conversation)) };
  }

  async getConversation(adminId: string, conversationId: string): Promise<ConversationVM> {
    const conversation = await this.store.getConversation(adminId, conversationId);
    if (!conversation) throw new ServiceError(404, 'NOT_FOUND', 'conversation not found');
    return this.toConversationView(conversation);
  }

  async markConversationRead(adminId: string, conversationId: string, requestId: string, traceId: string): Promise<ConversationVM> {
    const conversation = await this.store.markConversationRead(adminId, conversationId);
    if (!conversation) throw new ServiceError(404, 'NOT_FOUND', 'conversation not found');
    await this.audit({ actorId: adminId, action: 'conversation.read', targetRef: conversationId, requestId, traceId, payload: { unreadCount: 0 }, accountId: conversation.accountId });
    return this.toConversationView(conversation);
  }

  /**
   * Soft-delete a conversation on this platform only. The row and its message
   * history stay in the database and a later inbound message restores them;
   * nothing is deleted on the Xianyu side.
   */
  async deleteConversation(adminId: string, conversationId: string, requestId: string, traceId: string): Promise<ConversationVM> {
    const deleted = await this.store.softDeleteConversation(adminId, conversationId, 'user_deleted');
    if (!deleted) throw new ServiceError(404, 'NOT_FOUND', 'conversation not found');
    await this.audit({ actorId: adminId, action: 'conversation.deleted', targetRef: conversationId, requestId, traceId, payload: { reason: 'user_deleted' }, accountId: deleted.conversation.accountId });
    this.realtime.publish(deleted.event);
    try { void Promise.resolve(this.publishExternal?.(deleted.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed delete */ }
    return this.toConversationView(deleted.conversation);
  }

  /** Stage 3 D-18: list the recycle bin — soft-deleted conversations, newest deleted first. */
  async listDeletedConversations(adminId: string, query: ConversationListQuery): Promise<{ items: ConversationVM[]; nextCursor?: string; hasMore: boolean }> {
    const result = await this.store.listDeletedConversations(adminId, query);
    return { ...result, items: result.items.map((conversation) => this.toConversationView(conversation)) };
  }

  /**
   * Manually restore a soft-deleted conversation (stage 3 D-18). The row
   * and its message history come back to the list; nothing is re-fetched
   * from Xianyu. Symmetric with deleteConversation: audited and published
   * as a realtime event (`chat.conversation.restored`). New inbound
   * messages still restore a deleted conversation automatically, as before.
   */
  async restoreConversation(adminId: string, conversationId: string, requestId: string, traceId: string): Promise<ConversationVM> {
    const restored = await this.store.restoreDeletedConversation(adminId, conversationId);
    if (!restored) throw new ServiceError(404, 'NOT_FOUND', 'conversation not found or not deleted');
    await this.audit({ actorId: adminId, action: 'conversation.restored', targetRef: conversationId, requestId, traceId, payload: { reason: 'user_restored' }, accountId: restored.conversation.accountId });
    this.realtime.publish(restored.event);
    try { void Promise.resolve(this.publishExternal?.(restored.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed restore */ }
    return this.toConversationView(restored.conversation);
  }

  /**
   * Manual "sync deleted state": compare the local conversation index of one
   * account against the remote Xianyu list and soft-delete what is gone.
   * Safety rules (a failed or partial remote read must never delete data):
   * - the remote fetch throws or returns no list -> the whole sync fails and
   *   nothing is marked or deleted;
   * - a conversation missing for the first time is only marked
   *   (missing_since/missing_count), never deleted;
   * - a conversation is soft-deleted only after SYNC_DELETED_MISSING_THRESHOLD
   *   consecutive missing syncs, or after SYNC_DELETED_MISSING_GRACE_MS;
   * - conversations without a remote ref (local-only) are never compared;
   * - the diff is strictly scoped to the requested accountId.
   *
   * Stage 7 B adds `markOnly` (observation mode for the timed worker): the
   * diff and the marking run exactly as above, but a conversation that
   * reaches the delete threshold is counted in `wouldDelete` instead of
   * being soft-deleted. Only complete manual syncs advance the separate
   * deletion threshold. Background observations cannot authorize a deletion.
   */
  async syncDeletedConversations(input: { adminId: string; accountId: string; requestId: string; traceId: string; markOnly?: boolean }): Promise<SyncDeletedConversationsResult> {
    if (!(await this.store.hasAccountScope(input.adminId, input.accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    if (!this.listRemoteConversationRefs) throw new ServiceError(503, 'XIANYU_SYNC_UNAVAILABLE', 'conversation sync is not configured for this deployment');
    const local = await this.store.listConversationExternalRefs(input.adminId, input.accountId);
    let remoteRefs: string[] | undefined;
    try {
      remoteRefs = await this.listRemoteConversationRefs(input.adminId, input.accountId);
    } catch {
      throw new ServiceError(502, 'XIANYU_SYNC_FAILED', '闲鱼会话同步失败，未做任何删除');
    }
    if (remoteRefs === undefined) throw new ServiceError(502, 'XIANYU_SYNC_FAILED', '闲鱼会话列表不完整，已跳过删除比对，请稍后重试');
    const remote = new Set(remoteRefs);
    const deletedConversationIds: string[] = [];
    const wouldDeleteConversationIds: string[] = [];
    let missing = 0;
    for (const entry of local) {
      if (remote.has(entry.externalConversationRef)) {
        if (entry.missingSince || entry.missingCount > 0) await this.store.clearConversationMissing(input.adminId, entry.conversationId, entry.version);
        continue;
      }
      const marked = await this.store.markConversationMissing(input.adminId, entry.conversationId, entry.version, !input.markOnly);
      if (!marked) continue;
      missing += 1;
      const missingCount = (input.markOnly ? marked.missingCount : marked.manualMissingCount) ?? 0;
      const missingSince = input.markOnly ? marked.missingSince : marked.manualMissingSince;
      const missingSinceMs = missingSince ? Date.parse(missingSince) : Date.now();
      const overGrace = Date.now() - missingSinceMs >= SYNC_DELETED_MISSING_GRACE_MS;
      if (missingCount < SYNC_DELETED_MISSING_THRESHOLD && !overGrace) continue;
      if (input.markOnly) {
        wouldDeleteConversationIds.push(entry.conversationId);
        continue;
      }
      const deleted = await this.store.softDeleteConversation(input.adminId, entry.conversationId, 'remote_missing', marked.version);
      if (!deleted) continue;
      await this.audit({ actorId: input.adminId, action: 'conversation.deleted', targetRef: entry.conversationId, requestId: input.requestId, traceId: input.traceId, payload: { reason: 'remote_missing' as ConversationDeletedReason, missingCount, missingSince }, accountId: deleted.conversation.accountId });
      this.realtime.publish(deleted.event);
      try { void Promise.resolve(this.publishExternal?.(deleted.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed sync */ }
      deletedConversationIds.push(entry.conversationId);
    }
    const result: SyncDeletedConversationsResult = { accountId: input.accountId, checked: local.length, missing, deleted: deletedConversationIds.length, deletedConversationIds, wouldDelete: wouldDeleteConversationIds.length, wouldDeleteConversationIds, ...(input.markOnly ? { markOnly: true } : {}) };
    await this.audit({ actorId: input.adminId, action: 'conversation.sync-deleted', targetRef: input.accountId, requestId: input.requestId, traceId: input.traceId, payload: result, accountId: input.accountId });
    return result;
  }

  async listMessages(adminId: string, conversationId: string, query: MessageListQuery): Promise<{ items: MessageVM[]; nextCursor?: number; hasMore: boolean; latestCursor: number; hasMoreHistory: boolean; historyCursor?: string }> {
    await this.getConversation(adminId, conversationId);
    this.validateLimit(query.limit, 200);
    if (query.cursor !== undefined && (!Number.isSafeInteger(query.cursor) || query.cursor < 0)) throw new ServiceError(422, 'VALIDATION_FAILED', 'cursor must be a non-negative integer');
    if (query.beforeCursor !== undefined && !decodeMessageHistoryCursor(query.beforeCursor)) throw new ServiceError(422, 'VALIDATION_FAILED', 'beforeCursor is invalid');
    const result = await this.store.listMessages(adminId, conversationId, query);
    return { ...result, items: result.items.map((message) => this.toMessageView(message)) };
  }

  async listEvents(adminId: string, conversationId: string, afterCursor: number, limit = 100): Promise<RealtimeEventVM[]> {
    await this.getConversation(adminId, conversationId);
    this.validateLimit(limit, 200);
    if (!Number.isSafeInteger(afterCursor) || afterCursor < 0) throw new ServiceError(422, 'VALIDATION_FAILED', 'cursor must be a non-negative integer');
    const events = await this.store.listConversationEvents(adminId, conversationId, afterCursor, limit);
    return events.map((event) => toEventView(event));
  }

  async createMessage(input: { adminId: string; conversationId: string; direction: MessageRecord['direction']; senderRole: MessageRecord['senderRole']; bodyType: MessageRecord['bodyType']; bodyText?: string; bodyRef?: string; externalMessageRef?: string; source?: MessageRecord['source']; orderRef?: string; productRef?: string; riskFlags?: string[]; requestId: string; traceId: string }): Promise<{ message: MessageVM; event: RealtimeEventVM }> {
    const created = await this.store.createMessage(input);
    await this.audit({ actorId: input.adminId, action: 'conversation.message.created', targetRef: created.message.id, requestId: input.requestId, traceId: input.traceId, payload: { direction: created.message.direction, bodyType: created.message.bodyType, source: created.message.source }, accountId: created.message.accountId });
    const event = toEventView(created.event);
    this.realtime.publish(created.event);
    try { void Promise.resolve(this.publishExternal?.(created.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed message */ }
    return { message: this.toMessageView(created.message), event };
  }

  async importExternalMessage(input: { adminId: string; conversationId: string; direction: MessageRecord['direction']; senderRole: MessageRecord['senderRole']; bodyType: MessageRecord['bodyType']; bodyText?: string; bodyRef?: string; externalMessageRef: string; externalMessageRefAliases?: string[]; source?: MessageRecord['source']; riskFlags?: string[]; createdAt?: string; traceId: string }): Promise<{ message: MessageVM; event?: RealtimeEventVM; created: boolean }> {
    // A platform ID can arrive later as an alias, or vice versa. Reconcile
    // the entire group, including a concurrent duplicate during creation.
    let reconciled = await this.store.reconcileExternalMessage(input);
    const created = reconciled ? undefined : await this.store.createMessage(input);
    if (created?.created === false) reconciled = await this.store.reconcileExternalMessage(input);
    if (reconciled) {
      const message = reconciled.message;
      if (reconciled?.event) {
        this.realtime.publish(reconciled.event);
        try { void Promise.resolve(this.publishExternal?.(reconciled.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed message */ }
      }
      return { message: this.toMessageView(message), ...(reconciled?.event ? { event: toEventView(reconciled.event) } : {}), created: false };
    }
    if (!created || created.created === false) throw new ServiceError(409, 'MESSAGE_IDENTITY_CHANGED', '消息标识已变化，请重试');
    const event = toEventView(created.event);
    this.realtime.publish(created.event);
    try { void Promise.resolve(this.publishExternal?.(created.event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed external message */ }
    return { message: this.toMessageView(created.message), event, created: true };
  }

  async markExternalMessageRead(input: { adminId: string; accountId: string; conversationId: string; externalMessageRef?: string; readAt?: string; requestId: string; traceId: string }): Promise<{ messages: MessageVM[]; events: RealtimeEventVM[] }> {
    const conversation = await this.store.getConversation(input.adminId, input.conversationId);
    if (!conversation || conversation.accountId !== input.accountId) return { messages: [], events: [] };
    const result = input.externalMessageRef
      ? await this.store.markMessagesReadByExternalRef({ adminId: input.adminId, conversationId: input.conversationId, externalMessageRef: input.externalMessageRef, readAt: input.readAt })
      : await this.store.markLatestOutgoingRead({ adminId: input.adminId, conversationId: input.conversationId, readAt: input.readAt });
    if (result.messages.length === 0) return { messages: [], events: [] };
    await this.audit({ actorId: input.adminId, action: 'conversation.message.read', targetRef: input.conversationId, requestId: input.requestId, traceId: input.traceId, payload: { externalMessageRef: input.externalMessageRef, count: result.messages.length }, accountId: conversation.accountId });
    const events = result.events.map((event) => {
      this.realtime.publish(event);
      try { void Promise.resolve(this.publishExternal?.(event)).catch(() => undefined); } catch { /* Redis transport must not fail a committed receipt */ }
      return toEventView(event);
    });
    return { messages: result.messages.map((message) => this.toMessageView(message)), events };
  }

  private toConversationView(conversation: Awaited<ReturnType<Store['getConversation']>> extends infer T ? Exclude<T, undefined> : never): ConversationVM { return toConversationVM(conversation); }

  private toMessageView(message: MessageRecord): MessageVM { return toMessageVM(message); }

  private validateLimit(value: number | undefined, max: number): void {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > max)) throw new ServiceError(422, 'VALIDATION_FAILED', `limit must be between 1 and ${max}`);
  }
}
