ALTER TABLE messages.messages
  ADD COLUMN IF NOT EXISTS read_status integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS read_at timestamptz;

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

CREATE INDEX IF NOT EXISTS messages_conversation_read_status_idx
  ON messages.messages (conversation_id, direction, read_status, created_at);
