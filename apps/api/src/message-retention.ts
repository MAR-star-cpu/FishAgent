import { sha256 } from './security.js';
import { randomUUID } from 'node:crypto';
import type { MessageArchiveRecord, MessageRecord, Store } from './domain.js';
import type { ObjectStorage } from './object-storage.js';
import { MESSAGE_RETENTION_DAYS, messageRetentionCutoff, messageRetentionDays } from './record-retention-policy.js';

/**
 * Stage 7 D-18 — 180-day message retention (OVERALL_PLAN D-18, AUDIT §3
 * P1-5). Expired messages (created_at older than now - retentionDays) are
 * archived to object storage first, then recorded in
 * messages.message_archives (migration 089), then hard-deleted from
 * messages.messages. Order matters and is never reordered:
 *
 *   object-storage write -> archive row -> delete message row.
 *
 * - A failed object write skips that message (error recorded, no delete,
 *   retried next round).
 * - A failed index write rolls back the delete for that message. Object
 *   keys include the payload digest so concurrent uploads of changed rows
 *   cannot replace a committed archive. Unreferenced objects can be swept.
 * - A restore starts a new retention window. Live references from the
 *   inbox and auto-reply ledger keep the message in the live table.
 *
 * Rules (written down because the task explicitly asked):
 * - Soft-deleted messages follow the SAME 180-day rule (created_at, not
 *   deleted_at, decides expiry); their archive rows keep deleted_at /
 *   deleted_reason, so the deletion state survives the archive.
 * - Retention days are configurable (MESSAGE_RETENTION_DAYS env, default
 *   180, clamped 1–3650); changing the value only moves the cutoff, it
 *   never rewrites history.
 * - Archive records are queryable (listArchives, scope-checked) and
 *   restorable (restoreArchive re-inserts the message with its original
 *   id; a restore never duplicates a live row).
 */

export interface MessageRetentionOptions {
  retentionDays?: number;
  batchSize?: number;
  maxBatches?: number;
  now?: () => number;
}

export interface MessageRetentionArchiveResult {
  cutoff: string;
  retentionDays: number;
  archived: number;
  deleted: number;
  /** Short per-message failure codes (no message body text ever lands here). */
  errors: string[];
}

type RetentionStore = Pick<Store, 'listExpiredMessages' | 'archiveMessageIfUnchanged' | 'listMessageArchives' | 'getMessageArchive' | 'restoreMessageArchive' | 'hasAccountScope'>;

export class MessageRetentionService {
  private readonly retentionDays: number;
  private readonly batchSize: number;
  private readonly maxBatches: number;
  private readonly now: () => number;

  constructor(
    private readonly store: RetentionStore,
    private readonly objectStorage: ObjectStorage,
    options: MessageRetentionOptions = {},
  ) {
    this.retentionDays = messageRetentionDays(options.retentionDays ?? MESSAGE_RETENTION_DAYS);
    this.batchSize = Number.isFinite(options.batchSize) ? Math.max(1, Math.min(1000, Math.trunc(options.batchSize!))) : 100;
    this.maxBatches = Number.isFinite(options.maxBatches) ? Math.max(1, Math.min(100, Math.trunc(options.maxBatches!))) : 20;
    this.now = options.now ?? Date.now;
  }

  async archiveExpired(now = new Date(this.now()).toISOString()): Promise<MessageRetentionArchiveResult> {
    const cutoff = messageRetentionCutoff(now, this.retentionDays);
    const result: MessageRetentionArchiveResult = { cutoff, retentionDays: this.retentionDays, archived: 0, deleted: 0, errors: [] };
    const archiveDate = now.slice(0, 10);
    const excludeIds: string[] = [];
    for (let batch = 0; batch < this.maxBatches; batch++) {
      const messages = await this.store.listExpiredMessages({ createdBefore: cutoff, limit: this.batchSize, excludeIds });
      if (messages.length === 0) break;
      for (const message of messages) {
        const json = JSON.stringify(message);
        const storageKey = `message-retention/${message.accountId}/${archiveDate}/${message.id}-${sha256(json)}.json`;
        try {
          await this.objectStorage.putObject({ key: storageKey, body: Buffer.from(json), contentType: 'application/json' });
        } catch (error) {
          result.errors.push(`archive_failed:${message.id}:${shortError(error)}`);
          excludeIds.push(message.id);
          continue;
        }
        const row: MessageArchiveRecord = {
          id: randomUUID(), messageId: message.id, accountId: message.accountId, conversationId: message.conversationId,
          externalMessageRef: message.externalMessageRef, storageKey, payload: message,
          deletedAt: message.deletedAt, deletedReason: message.deletedReason, archivedAt: now, createdAt: message.createdAt,
        };
        try {
          if (await this.store.archiveMessageIfUnchanged(row, cutoff)) {
            result.archived += 1;
            result.deleted += 1;
          } else excludeIds.push(message.id);
        } catch (error) {
          result.errors.push(`archive_record_failed:${message.id}:${shortError(error)}`);
          excludeIds.push(message.id);
        }
      }
      if (messages.length < this.batchSize) break;
    }
    return result;
  }

  async listArchives(adminId: string, input: { accountId?: string; limit?: number }): Promise<MessageArchiveRecord[]> {
    return this.store.listMessageArchives(adminId, input);
  }

  async restoreArchive(adminId: string, archiveId: string): Promise<MessageRecord | undefined> {
    return this.store.restoreMessageArchive(adminId, archiveId);
  }
}

export function shortError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const label = typeof code === 'string' ? code : error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{2,63}$/.test(label) ? label : 'UNKNOWN';
}
