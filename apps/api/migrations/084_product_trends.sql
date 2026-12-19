CREATE TABLE IF NOT EXISTS products.hot_samples (
 admin_id uuid REFERENCES auth.admins(id) ON DELETE CASCADE,
 account_id uuid REFERENCES accounts.accounts(id) ON DELETE CASCADE,
 kind text CHECK(kind IN ('shop','market','price')),
 topic text, item text, day date, observed timestamptz NOT NULL,
 title text NOT NULL, wants bigint, price bigint,
 PRIMARY KEY(admin_id,account_id,kind,topic,day,item)
);
CREATE INDEX IF NOT EXISTS hot_expiry ON products.hot_samples(day);
CREATE TABLE IF NOT EXISTS products.hot_watches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
 account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('market','price')),
 topic text NOT NULL, title text NOT NULL, baseline bigint, threshold integer CHECK(threshold>0),
 due timestamptz NOT NULL DEFAULT now(), checked timestamptz, problem text,
 lease uuid, UNIQUE(admin_id,account_id,kind,topic)
);
CREATE INDEX IF NOT EXISTS hot_due ON products.hot_watches(due);
ALTER TABLE accounts.notification_jobs
 ADD COLUMN IF NOT EXISTS watch_id uuid,
 ADD COLUMN IF NOT EXISTS hot_day date,
 ADD COLUMN IF NOT EXISTS hot_message text;
ALTER TABLE accounts.notification_jobs DROP CONSTRAINT IF EXISTS notification_jobs_event_check;
ALTER TABLE accounts.notification_jobs ADD CONSTRAINT notification_jobs_event_check
 CHECK(event IN ('offline','expired','verification','recovered','reminder','test','breakout','price'));
CREATE UNIQUE INDEX IF NOT EXISTS hot_daily ON accounts.notification_jobs(watch_id,hot_day) WHERE hot_day IS NOT NULL;
