ALTER TABLE accounts.accounts
  ADD COLUMN IF NOT EXISTS transport_episode uuid;

ALTER TABLE accounts.risk_alert_outbox
  DROP CONSTRAINT IF EXISTS risk_alert_outbox_event_type_check;

ALTER TABLE accounts.risk_alert_outbox
  ADD CONSTRAINT risk_alert_outbox_event_type_check
  CHECK (event_type IN (
    'verification_required',
    'verification_cleared',
    'transport_disconnected',
    'transport_reconnected'
  ));
