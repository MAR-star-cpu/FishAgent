CREATE TABLE IF NOT EXISTS accounts.notification_settings (
  admin_id uuid REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1,
  secret text NOT NULL,
  issue text,
  since_at timestamptz,
  notified boolean NOT NULL DEFAULT false,
  reminded boolean NOT NULL DEFAULT false,
  recovered_at timestamptz,
  last_test_at timestamptz,
  PRIMARY KEY (admin_id, account_id)
);
CREATE TABLE IF NOT EXISTS accounts.notification_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id uuid NOT NULL,
  account_id uuid NOT NULL,
  revision integer NOT NULL,
  channel text NOT NULL CHECK (channel IN ('wechat','email')),
  event text NOT NULL CHECK (event IN ('offline','expired','verification','recovered','reminder','test')),
  created_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','accepted','failed','cancelled')),
  FOREIGN KEY (admin_id,account_id) REFERENCES accounts.notification_settings ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS notification_jobs_due ON accounts.notification_jobs(due_at,id) WHERE status='queued';
CREATE INDEX IF NOT EXISTS notification_history ON accounts.notification_jobs(admin_id,account_id,id DESC);
