ALTER TABLE accounts.risk_alert_outbox
  ADD COLUMN IF NOT EXISTS webhook_status text NOT NULL DEFAULT 'disabled',
  ADD COLUMN IF NOT EXISTS webhook_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS webhook_next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS webhook_last_error text,
  ADD COLUMN IF NOT EXISTS webhook_sent_at timestamptz;

ALTER TABLE accounts.risk_alert_outbox
  DROP CONSTRAINT IF EXISTS risk_alert_outbox_webhook_status_check;

ALTER TABLE accounts.risk_alert_outbox
  ADD CONSTRAINT risk_alert_outbox_webhook_status_check
  CHECK (webhook_status IN ('pending', 'sent', 'disabled'));

ALTER TABLE accounts.risk_alert_outbox ALTER COLUMN webhook_status SET DEFAULT 'pending';

CREATE INDEX IF NOT EXISTS risk_alert_outbox_webhook_pending_idx
  ON accounts.risk_alert_outbox (webhook_next_attempt_at, created_at)
  WHERE webhook_status = 'pending';
