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
 * - A failed archive-row write skips the delete for the whole batch (the
 *   object bytes are orphaned in storage — harmless, and a retention sweep
 *   can clean unreferenced keys, same as the AI-image note in
 *   auto-listing.ts).
 * - The archive row is UNIQUE on message_id, so a crash between the row
 *   write and the delete re-archives nothing on the next round: the object
 *   is overwritten under the same key, the row insert is a no-op, and the
 *   message is still deleted.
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

type RetentionStore = Pick<Store, 'listExpiredMessages' | 'recordMessageArchives' | 'deleteMessagesByIds' | 'listMessageArchives' | 'getMessageArchive' | 'restoreMessageArchive' | 'hasAccountScope'>;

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
    for (let batch = 0; batch < this.maxBatches; batch++) {
      const messages = await this.store.listExpiredMessages({ createdBefore: cutoff, limit: this.batchSize });
      if (messages.length === 0) break;
      const rows: MessageArchiveRecord[] = [];
      const archivableIds: string[] = [];
      for (const message of messages) {
        const storageKey = `message-retention/${message.accountId}/${archiveDate}/${message.id}.json`;
        try {
          await this.objectStorage.putObject({ key: storageKey, body: Buffer.from(JSON.stringify(message)), contentType: 'application/json' });
        } catch (error) {
          result.errors.push(`archive_failed:${message.id}:${shortError(error)}`);
          continue;
        }
        rows.push({
          id: randomUUID(),
          messageId: message.id,
          accountId: message.accountId,
          conversationId: message.conversationId,
          externalMessageRef: message.externalMessageRef,
          storageKey,
          payload: message,
          ...(message.deletedAt ? { deletedAt: message.deletedAt } : {}),
          ...(message.deletedReason ? { deletedReason: message.deletedReason } : {}),
          archivedAt: now,
          createdAt: message.createdAt,
        });
        archivableIds.push(message.id);
      }
      if (archivableIds.length === 0) break;
      try {
        result.archived += await this.store.recordMessageArchives(rows);
      } catch (error) {
        result.errors.push(`archive_record_failed:${shortError(error)}`);
        continue;
      }
      try {
        result.deleted += await this.store.deleteMessagesByIds(archivableIds);
      } catch (error) {
        result.errors.push(`archive_delete_failed:${shortError(error)}`);
      }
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
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[^A-Za-z0-9_:\-.]/g, '_').slice(0, 120) || 'UNKNOWN';
}
