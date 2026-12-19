import type { Pool } from 'pg';
import { audience, decode, transaction } from './notification-settings.js';
import { sendNotification } from './notification-channel.js';

export class NotificationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  constructor(
    private pool: Pool,
    private key: string,
    private send = sendNotification,
  ) {}
  start() {
    const tick = () => {
      void this.poll().catch(() => console.error('ACCOUNT_NOTIFICATION_POLL_FAILED'));
    };
    this.timer = setInterval(tick, 5000);
    tick();
  }
  async stop() {
    clearInterval(this.timer);
    await this.running;
  }
  poll() {
    return (this.running ??= this.run().finally(() => {
      this.running = undefined;
    }));
  }
  private async run() {
    await this.scan();
    await Promise.all(Array.from({ length: 4 }, () => this.deliver()));
  }
  async scan() {
    await transaction(this.pool, async (db) => {
      await db.query(`update accounts.notification_jobs j set status='cancelled'
        where j.status='queued' and (j.created_at < now()-interval '30 minutes' or not exists(
          select 1 from accounts.notification_settings s join accounts.accounts a on a.id=s.account_id
          where s.admin_id=j.admin_id and s.account_id=j.account_id and ${audience}))`);
      const rows = await db.query(`select s.*,now() as at,case
        when a.risk_episode is not null or a.status='verification_required' then 'verification'
        when a.status='expired' or c.status='expired' or c.expires_at<=now() then 'expired'
        when a.status='pending' then 'pending'
        when a.transport_status='connected' and a.transport_seen_at between now()-interval '15 seconds' and now() then null
        else 'offline' end as problem
        from accounts.notification_settings s join accounts.accounts a on a.id=s.account_id
        left join auth.account_credentials c on c.account_id=a.id
        where ${audience} for update of s skip locked`);
      for (const row of rows.rows) {
        const ids = [row.admin_id, row.account_id];
        let { problem, issue, notified, reminded, since_at: since, recovered_at: recovery, at } = row;
        if (problem === 'pending' || (!problem && !issue)) continue;
        let event: string | undefined;
        if (problem) {
          if (issue !== problem || (recovery && !notified)) {
            issue = problem;
            since = at;
            notified = false;
            reminded = false;
          }
          recovery = null;
          if (!notified && (problem !== 'offline' || +at - +since >= 60000)) {
            event = problem;
            notified = true;
          } else if (notified && !reminded && +at - +since >= 900000) {
            event = 'reminder';
            reminded = true;
          } else if (row.issue === issue && !row.recovered_at) continue;
        } else if (notified && !recovery) {
          recovery = at;
        } else if (!notified || +at - +recovery >= 10000) {
          if (notified) event = 'recovered';
          issue = null;
          since = null;
          recovery = null;
          notified = false;
          reminded = false;
        } else continue;
        let p;
        if (event) {
          try {
            p = decode(row.secret, this.key);
          } catch {
            console.error('ACCOUNT_NOTIFICATION_DECRYPT_FAILED');
            continue;
          }
        }
        await db.query(
          `update accounts.notification_settings set issue=$3,since_at=$4,notified=$5,reminded=$6,recovered_at=$7
          where admin_id=$1 and account_id=$2`,
          [...ids, issue, since, notified, reminded, recovery],
        );
        if (row.issue !== issue)
          await db.query(
            `update accounts.notification_jobs set status='cancelled'
          where admin_id=$1 and account_id=$2 and status='queued' and event not in ('test','breakout','price')`,
            ids,
          );
        if (!event || !p) continue;
        for (const channel of ['wechat', 'email'] as const)
          if (p[channel])
            await db.query(
              'insert into accounts.notification_jobs(admin_id,account_id,revision,channel,event) values($1,$2,$3,$4,$5)',
              [...ids, row.revision, channel, event],
            );
      }
    });
  }
  private async deliver() {
    // Increment attempts at claim time. A late result cannot overwrite a newer lease.
    const job = (
      await this.pool.query(`with next as (
      select j.id,s.secret,a.display_name from accounts.notification_jobs j
      join accounts.notification_settings s using(admin_id,account_id)
      join accounts.accounts a on a.id=s.account_id
      where j.revision=s.revision and j.status='queued' and j.due_at<=now() and ${audience}
      order by j.id limit 1 for update of j skip locked)
      update accounts.notification_jobs j set attempts=attempts+1,due_at=now()+interval '90 seconds'
      from next where j.id=next.id returning j.*,next.secret,next.display_name`)
    ).rows[0];
    if (!job) return;
    let status = 'accepted';
    try {
      if (job.attempts > 5) throw new Error('EXHAUSTED');
      await this.send(
        decode(job.secret, this.key),
        job.channel,
        job.event,
        job.display_name || '闲鱼账号',
        job.created_at,
        job.hot_message,
      );
    } catch {
      status = job.attempts >= 5 ? 'failed' : 'queued';
    }
    await this.pool.query(
      `update accounts.notification_jobs set status=$3,due_at=now()+$4*interval '1 second'
      where id=$1 and attempts=$2 and status='queued'`,
      [job.id, job.attempts, status, 15 * 2 ** (job.attempts - 1)],
    );
  }
}
