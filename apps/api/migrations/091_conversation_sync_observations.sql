-- Historic missing_count may contain timed observations. Never promote it
-- to deletion evidence. Manual checks start from zero on first upgrade.
alter table messages.conversations
  add column if not exists manual_missing_count integer not null default 0,
  add column if not exists manual_missing_since timestamptz;
create index if not exists auto_reply_runs_outbound_message_idx
  on messages.auto_reply_runs (outbound_message_id) where outbound_message_id is not null;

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
