-- Stage 7 D-18 (OVERALL_PLAN D-18, AUDIT §3 P1-5): 180-day message
-- retention archive index. Expired messages (created_at older than the
-- cutoff) are archived to object storage first, then recorded here, then
-- hard-deleted from messages.messages. One row per message (UNIQUE on
-- message_id, so a re-run after a crash never double-archives); payload
-- holds the full MessageRecord JSON so the message can be restored with
-- its original id. Soft-deleted messages follow the same 180-day rule —
-- their deleted_at/deleted_reason are copied into the archive row, not
-- handled by a separate path. account_id cascades on account delete so a
-- purged account leaves no archive rows behind.
CREATE TABLE IF NOT EXISTS messages.message_archives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  external_message_ref text,
  storage_key text NOT NULL,
  payload jsonb NOT NULL,
  deleted_at timestamptz,
  deleted_reason text
    CHECK (deleted_reason IS NULL OR deleted_reason IN ('user_deleted','remote_missing','recalled','retention')),
  archived_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL,
  restored_at timestamptz
);
CREATE INDEX IF NOT EXISTS message_archives_account_archived_idx
  ON messages.message_archives (account_id, archived_at DESC, id);
CREATE INDEX IF NOT EXISTS message_archives_conversation_idx
  ON messages.message_archives (conversation_id, archived_at DESC, id);
