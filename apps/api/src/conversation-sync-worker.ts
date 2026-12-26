import type { AccountStatus, Store } from './domain.js';
import type { MessageService } from './messages.js';
import { planXianyuChatRefresh } from './xianyu-chat-refresh-policy.js';

/**
 * Stage 7 B — timed full comparison worker (OVERALL_PLAN D-18, AUDIT §4.4
 * plan B). One worker, two passes per account:
 *
 * 1. Conversation-level (every round): reuses MessageService
 *    .syncDeletedConversations — the same diff logic as the manual
 *    "同步删除状态" button, never a second copy. The worker runs it in
 *    `markOnly` observation mode: a conversation absent from the remote
 *    list is only marked (missing_since/missing_count, visible in the
 *    conversation list as "远端缺失×N"), and a conversation that reaches
 *    the 3-miss / 24h threshold is counted in `wouldDelete`, NOT
 *    soft-deleted. Auto-hide stays off until the one-week observation
 *    proves zero false marks; flipping it on later means passing
 *    markOnly: false here — no new diff code.
 * 2. Message-level (at most once per account per 24h, never high
 *    frequency): for the most recent N conversations, fetch the latest
 *    remote message page (read-only, no import) and soft-delete local
 *    messages with reason='recalled' that are inside the fetched window
 *    but absent remotely. This is the recall fallback while the push
 *    spike (C) is unverified — see docs/operations/recall-spike-stage7.md.
 *
 * Safety (the same rules as the manual sync, enforced at every step):
 * - a failed remote read skips that account / conversation for the round
 *   and deletes nothing — a failure is never read as "remote is empty";
 * - only compare strictly inside a complete, fully parsed page and only
 *   while the local conversation is still at its original version;
 * - conversations already marked remote-missing are skipped for message
 *   comparison (their remote list entry is gone, so there is no list to
 *   compare against);
 * - the diff is strictly per accountId; one account's failure never
 *   touches another account's data.
 *
 * Cadence reuses planXianyuChatRefresh (D-05 backoff lives inside the
 * MTOP/IM calls this worker makes — listConversations/listMessages go
 * through XianyuMtopClient.callApi and withAccountFailure, so a 429
 * pauses the account for 30 min and the round skips it instead of
 * hammering): day 25–45 min, evening 45–90 min, night 90–180 min.
 */

export interface RemoteMessageRefs {
  refs: string[];
  oldestCreatedAt?: string;
  newestCreatedAt?: string;
  complete?: boolean;
  hasMore: boolean;
}

export type RemoteMessageRefsFetcher = (adminId: string, accountId: string, conversationId: string, limit: number) => Promise<RemoteMessageRefs>;

export interface ConversationSyncWorkerOptions {
  enabled?: boolean;
  /** Recent conversations per account for the message-level comparison. Default 20. */
  recentConversations?: number;
  /** Remote message refs fetched per conversation (latest page). Default 100. */
  remoteMessageLimit?: number;
  /** Minimum gap between message-level comparisons per account. Default 24h. */
  messageCompareIntervalMs?: number;
  random?: () => number;
  onError?: (error: unknown) => void;
}

export interface ConversationSyncPollResult {
  accountsChecked: number;
  accountsSkipped: number;
  conversationsChecked: number;
  conversationsMissing: number;
  wouldDelete: number;
  messagesCompared: number;
  messagesRecalled: number;
  messageComparisonSkipped: number;
}

type SyncStore = Pick<Store, 'listAdminIds' | 'findAdminById' | 'listAccounts' | 'listConversations' | 'softDeleteMessagesNotInSince'>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Same eligibility as ProductAutomationOrderRefreshWorker: only accounts that can still talk to Xianyu. */
function isSyncEligible(status: AccountStatus): boolean {
  return status === 'connected' || status === 'degraded' || status === 'disconnected';
}

export class ConversationSyncWorker {
  private readonly enabled: boolean;
  private readonly recentConversations: number;
  private readonly remoteMessageLimit: number;
  private readonly messageCompareIntervalMs: number;
  private readonly random: () => number;
  private readonly onError: (error: unknown) => void;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<ConversationSyncPollResult>;
  private stopping = false;
  private readonly lastMessageComparisonAt = new Map<string, number>();

  constructor(
    private readonly store: SyncStore,
    private readonly messages: MessageService,
    private readonly fetchRemoteMessageRefs: RemoteMessageRefsFetcher,
    options: ConversationSyncWorkerOptions = {},
  ) {
    this.enabled = options.enabled ?? true;
    this.recentConversations = Math.min(100, Math.max(1, Math.trunc(options.recentConversations ?? 20)));
    this.remoteMessageLimit = Math.min(200, Math.max(1, Math.trunc(options.remoteMessageLimit ?? 100)));
    this.messageCompareIntervalMs = Math.max(60_000, options.messageCompareIntervalMs ?? DAY_MS);
    this.random = options.random ?? Math.random;
    this.onError = options.onError ?? (() => undefined);
  }

  /** Delay until the next round, from the same plan the chat refresh uses. Exposed for tests. */
  nextDelayMs(now = Date.now(), random = this.random): number {
    return planXianyuChatRefresh(now, random).delayMs;
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.stopping = false;
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  private schedule(): void {
    if (this.stopping || this.enabled === false) return;
    const plan = planXianyuChatRefresh(Date.now(), this.random);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void Promise.resolve().then(async () => {
        if (this.stopping) return;
        // Same boundary rule as the credential refresh: a plan whose
        // interval would cross into the next period waits for the boundary
        // instead of running at the edge of a quieter period.
        if (plan.refresh && planXianyuChatRefresh(Date.now(), () => 0).period === plan.period) {
          await this.pollOnce().catch((error) => this.onError(error));
        }
      }).catch((error) => this.onError(error)).finally(() => {
        if (!this.stopping) this.schedule();
      });
    }, plan.delayMs);
    this.timer.unref?.();
  }

  async pollOnce(now = new Date().toISOString()): Promise<ConversationSyncPollResult> {
    if (!this.enabled) return { accountsChecked: 0, accountsSkipped: 0, conversationsChecked: 0, conversationsMissing: 0, wouldDelete: 0, messagesCompared: 0, messagesRecalled: 0, messageComparisonSkipped: 0 };
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.pollAllAccounts(now).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async pollAllAccounts(now: string): Promise<ConversationSyncPollResult> {
    const result: ConversationSyncPollResult = { accountsChecked: 0, accountsSkipped: 0, conversationsChecked: 0, conversationsMissing: 0, wouldDelete: 0, messagesCompared: 0, messagesRecalled: 0, messageComparisonSkipped: 0 };
    const nowMs = Date.parse(now);
    for (const adminId of await this.store.listAdminIds()) {
      const admin = await this.store.findAdminById(adminId);
      if (!admin || admin.status !== 'active') continue;
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages) {
        const accounts = await this.store.listAccounts(adminId, { page, pageSize: 100 });
        totalPages = accounts.totalPages;
        for (const account of accounts.items) {
          if (!isSyncEligible(account.status)) continue;
          const requestId = `conversation-sync:${account.id}:${now}`;
          try {
            const sync = await this.messages.syncDeletedConversations({ adminId, accountId: account.id, requestId, traceId: requestId, markOnly: true });
            result.accountsChecked += 1;
            result.conversationsChecked += sync.checked;
            result.conversationsMissing += sync.missing;
            result.wouldDelete += sync.wouldDelete ?? 0;
          } catch (error) {
            // A failed remote read skips this account for the round and
            // deletes nothing — syncDeletedConversations already fails
            // closed, and the message pass below must not run either.
            result.accountsSkipped += 1;
            this.onError({ scope: 'conversation_sync', adminId, accountId: account.id, error });
            continue;
          }
          await this.compareRecentMessages(adminId, account.id, nowMs, result);
        }
        page += 1;
      }
    }
    return result;
  }

  /**
   * Message-level recall fallback, at most once per account per 24h. Only
   * conversations present on the remote list are compared (a conversation
   * already marked remote-missing has no remote list to compare against).
   */
  private async compareRecentMessages(adminId: string, accountId: string, nowMs: number, result: ConversationSyncPollResult): Promise<void> {
    const lastAt = this.lastMessageComparisonAt.get(accountId);
    if (lastAt !== undefined && nowMs - lastAt < this.messageCompareIntervalMs) return;
    let conversations;
    try {
      conversations = (await this.store.listConversations(adminId, { accountId, limit: this.recentConversations })).items;
    } catch (error) {
      result.messageComparisonSkipped += 1;
      this.onError({ scope: 'conversation_sync_message_list', adminId, accountId, error });
      return;
    }
    // The daily slot is consumed once the list loaded, even if individual
    // conversations are skipped below — a skipped conversation is not a
    // reason to re-run the whole account the next round.
    this.lastMessageComparisonAt.set(accountId, nowMs);
    for (const conversation of conversations) {
      if (!conversation.externalConversationRef) continue;
      if (conversation.missingSince || (conversation.missingCount ?? 0) > 0) continue;
      let remote: RemoteMessageRefs;
      try {
        remote = await this.fetchRemoteMessageRefs(adminId, accountId, conversation.id, this.remoteMessageLimit);
      } catch (error) {
        result.messageComparisonSkipped += 1;
        this.onError({ scope: 'conversation_sync_message_fetch', adminId, accountId, conversationId: conversation.id, error });
        continue;
      }
      if (remote.complete !== true || remote.hasMore !== false || !remote.oldestCreatedAt || !remote.newestCreatedAt
        || !(Date.parse(remote.oldestCreatedAt) < Date.parse(remote.newestCreatedAt)) || remote.refs.length === 0) {
        // No window to compare against (empty page or unparseable
        // timestamps): skip, never treat "no refs" as "all recalled".
        result.messageComparisonSkipped += 1;
        continue;
      }
      try {
        const recalled = await this.store.softDeleteMessagesNotInSince(adminId, conversation.id, remote.refs, remote.oldestCreatedAt, 'recalled', { before: remote.newestCreatedAt, expectedVersion: conversation.version });
        result.messagesCompared += 1;
        result.messagesRecalled += recalled;
      } catch (error) {
        result.messageComparisonSkipped += 1;
        this.onError({ scope: 'conversation_sync_message_delete', adminId, accountId, conversationId: conversation.id, error });
      }
    }
  }
}
