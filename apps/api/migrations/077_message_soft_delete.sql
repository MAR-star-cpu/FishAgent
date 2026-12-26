-- 077_message_soft_delete: soft-delete support for conversations/messages (D).
-- Apply: add deleted_at/deleted_reason + remote-missing tracking; extend the
-- events type CHECK with chat.message.deleted / chat.conversation.deleted.
-- The API never hard-deletes a conversation or message: a soft-deleted row
-- stays in the database, is hidden from every list/read path and can be
-- restored by the next inbound message for that conversation.
-- Rollback: keep the columns for audit. Stop reading them in the API first
-- (contract), and only drop the new columns after confirming no deployed
-- API reads them. Do not delete message history as part of a rollback.
ALTER TABLE messages.conversations
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_reason text
    CHECK (deleted_reason IS NULL OR deleted_reason IN ('user_deleted', 'remote_missing', 'recalled', 'retention')),
  ADD COLUMN IF NOT EXISTS missing_since timestamptz,
  ADD COLUMN IF NOT EXISTS missing_count integer NOT NULL DEFAULT 0 CHECK (missing_count >= 0);
ALTER TABLE messages.messages
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_reason text
    CHECK (deleted_reason IS NULL OR deleted_reason IN ('user_deleted', 'remote_missing', 'recalled', 'retention'));
CREATE INDEX IF NOT EXISTS conversations_account_deleted_idx
  ON messages.conversations (account_id, deleted_at, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS messages_conversation_deleted_idx
  ON messages.messages (conversation_id, deleted_at, created_at, id);
CREATE INDEX IF NOT EXISTS conversations_account_missing_idx
  ON messages.conversations (account_id, missing_since) WHERE missing_since IS NOT NULL;

-- migrate.mjs replays all files. Never narrow an event constraint over existing history.
DO $event_types$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid='messages.events'::regclass
      AND conname='events_type_check' AND pg_get_constraintdef(oid) LIKE '%chat.conversation.restored%'
  ) THEN
    ALTER TABLE messages.events DROP CONSTRAINT IF EXISTS events_type_check;
    ALTER TABLE messages.events ADD CONSTRAINT events_type_check CHECK (type IN (
      'chat.message.created', 'chat.message.updated', 'chat.message.deleted',
      'chat.conversation.updated', 'chat.conversation.deleted', 'chat.conversation.restored', 'chat.connection.changed'));
  END IF;
END
$event_types$;
