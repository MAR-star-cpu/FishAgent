import type { Store } from './domain.js';
import { cleanupBatchLimit, retentionCutoff } from './record-retention-policy.js';
import type { MessageRetentionArchiveResult } from './message-retention.js';
import { shortError } from './message-retention.js';

type RetentionStore = Pick<Store, 'cleanupInboundQuarantine' | 'cleanupAuditEvents'>;
/** Stage 7 D-18: the message-retention pass plugs in here (archive to object storage, then delete). */
export type MessageRetentionPass = (now: string) => Promise<MessageRetentionArchiveResult>;
export interface RecordRetentionOptions {
  enabled?: boolean;
  pollMs?: number;
  batchSize?: number;
  maxBatches?: number;
  messageRetention?: MessageRetentionPass;
  onError?: (error: unknown) => void;
}

export interface RecordRetentionPollResult {
  cutoff: string;
  quarantineDeleted: number;
  auditDeleted: number;
  /** Stage 7 D-18: messages archived to object storage this round. */
  messagesArchived: number;
  /** Stage 7 D-18: archived messages hard-deleted this round. */
  messagesDeleted: number;
  /** Stage 7 D-18: the 180-day (or configured) cutoff the message pass used. */
  messageRetentionCutoff?: string;
  /** Stage 7 D-18: short per-message failure codes from the message pass (a failure never blocks the quarantine/audit cleanup above). */
  messageArchiveErrors: string[];
}

export class RecordRetentionWorker {
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<RecordRetentionPollResult>;
  private stopping = false;
  private readonly batchSize: number;
  private readonly maxBatches: number;

  constructor(private readonly store: RetentionStore, private readonly options: RecordRetentionOptions = {}) {
    this.batchSize = cleanupBatchLimit(options.batchSize);
    this.maxBatches = Number.isFinite(options.maxBatches) ? Math.max(1, Math.min(100, Math.trunc(options.maxBatches!))) : 20;
  }

  start(): void {
    if (this.options.enabled === false || this.timer) return;
    this.stopping = false;
    const poll = () => { void this.pollOnce().catch(error => this.options.onError?.(error)); };
    poll();
    const requested = this.options.pollMs ?? 60_000;
    this.timer = setInterval(poll, Number.isFinite(requested) ? Math.max(5000, requested) : 60_000);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async pollOnce(now = new Date().toISOString()): Promise<RecordRetentionPollResult> {
    if (this.inFlight) return this.inFlight;
    const cutoff = retentionCutoff(now);
    if (this.options.enabled === false || this.stopping) return { cutoff, quarantineDeleted: 0, auditDeleted: 0, messagesArchived: 0, messagesDeleted: 0, messageArchiveErrors: [] };
    this.inFlight = this.cleanup(cutoff, now).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async cleanup(cutoff: string, now: string): Promise<RecordRetentionPollResult> {
    const drain = async (table: string, remove: RetentionStore['cleanupAuditEvents']) => {
      let deleted = 0;
      const deadline = Date.now() + 15_000;
      for (let batch = 0; batch < this.maxBatches && !this.stopping && Date.now() < deadline; batch++) {
        const count = await remove({ createdBefore: cutoff, limit: this.batchSize });
        deleted += count;
        if (count < this.batchSize) break;
      }
      if (deleted) console.log(JSON.stringify({ component: 'record-retention-worker', table, deleted, cutoff }));
      return deleted;
    };
    // A failure in one table must not prevent the other from being cleaned.
    const results = await Promise.allSettled([
      drain('quarantine', input => this.store.cleanupInboundQuarantine(input)),
      drain('audit', input => this.store.cleanupAuditEvents(input)),
    ]);
    const errors = results.filter(result => result.status === 'rejected');
    if (errors.length) throw new AggregateError(errors.map(result => result.reason), 'RECORD_RETENTION_FAILED');
    const outcome: RecordRetentionPollResult = { cutoff, quarantineDeleted: (results[0] as PromiseFulfilledResult<number>).value,
      auditDeleted: (results[1] as PromiseFulfilledResult<number>).value, messagesArchived: 0, messagesDeleted: 0, messageArchiveErrors: [] };
    // Stage 7 D-18: the message pass runs after quarantine/audit and never
    // blocks them — its failure is recorded in the result, not thrown.
    if (this.options.messageRetention && !this.stopping) {
      try {
        const retention = await this.options.messageRetention(now);
        outcome.messagesArchived = retention.archived;
        outcome.messagesDeleted = retention.deleted;
        outcome.messageRetentionCutoff = retention.cutoff;
        outcome.messageArchiveErrors = retention.errors;
        if (retention.archived || retention.deleted) console.log(JSON.stringify({ component: 'record-retention-worker', table: 'messages', archived: retention.archived, deleted: retention.deleted, cutoff: retention.cutoff }));
        if (retention.errors.length) this.options.onError?.({ scope: 'message_retention', errors: retention.errors });
      } catch (error) {
        // Stage 7 review N-3: the worker layer used the raw error message
        // here while the service layer cleans with shortError. Use the
        // same cleaning so no message body or database detail leaks into
        // the recorded archive errors.
        outcome.messageArchiveErrors = [shortError(error)];
        this.options.onError?.({ scope: 'message_retention', errors: outcome.messageArchiveErrors });
      }
    }
    return outcome;
  }
}
