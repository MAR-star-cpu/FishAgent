import type { Pool, PoolClient } from 'pg';
import { decryptCredentialValue, encryptCredentialValue } from './credential-crypto.js';
import { defaults, preferences, type Preferences } from './notification-channel.js';
import { ServiceError } from './services.js';

// Recheck active membership and the account grant for every background delivery.
export const audience = `exists (
  select 1 from auth.account_scopes g join auth.admins u on u.id=g.admin_id
  where g.account_id=s.account_id and g.admin_id=s.admin_id and g.scope='manage'
    and g.status='active' and (g.expires_at is null or g.expires_at>now()) and u.status='active'
    and (u.role='admin' or exists(select 1 from auth.registration_invites i where i.used_by=u.id
      and i.used_at is not null and i.expires_at>now() and i.revoked_at is null and i.disabled_at is null and i.deleted_at is null))
) and a.status<>'disabled' and a.deletion_started_at is null`;

export function decode(secret: string, key: string): Preferences {
  return JSON.parse(decryptCredentialValue(secret, key));
}

export async function transaction<T>(pool: Pool, fn: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('begin');
    const result = await fn(db);
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    db.release();
  }
}

export async function notificationSettings(
  pool: Pool,
  key: string,
  admin: string,
  account: string,
  body?: Record<string, unknown>,
) {
  return transaction(pool, async (db) => {
    const ids = [admin, account];
    const grant = await db.query(
      `select 1 from auth.account_scopes s join accounts.accounts a on a.id=s.account_id
      where s.admin_id=$1 and s.account_id=$2 and s.scope='manage' and s.status='active' and ${audience} for share of s`,
      ids,
    );
    if (!grant.rowCount) throw new ServiceError(403, 'FORBIDDEN', '需要账号管理权限');
    const row = (
      await db.query(
        'select * from accounts.notification_settings where admin_id=$1 and account_id=$2 for update',
        ids,
      )
    ).rows[0];
    let p = row ? decode(row.secret, key) : defaults;
    let revision = Number(row?.revision ?? 0);
    if (body) {
      const conflict = new ServiceError(409, 'VERSION_CONFLICT', '配置已更新，请刷新后重试');
      if (body.revision !== revision) throw conflict;
      if (body.action === 'test') {
        const channel = body.channel;
        if ((channel !== 'wechat' && channel !== 'email') || !p[channel])
          throw new ServiceError(422, 'CHANNEL_DISABLED', '请先保存并启用该渠道');
        const ok = await db.query(
          `update accounts.notification_settings set last_test_at=now() where admin_id=$1 and account_id=$2
          and (last_test_at is null or last_test_at < now()-interval '10 seconds')`,
          ids,
        );
        if (!ok.rowCount) throw new ServiceError(429, 'TEST_LIMIT', '请间隔 10 秒再测试');
        await db.query(
          "insert into accounts.notification_jobs(admin_id,account_id,revision,channel,event) values($1,$2,$3,$4,'test')",
          [...ids, revision, channel],
        );
      } else if (body.action === 'save') {
        p = preferences(body, p);
        const saved = await db.query(
          `insert into accounts.notification_settings as s(admin_id,account_id,secret) values($1,$2,$3)
          on conflict(admin_id,account_id) do update set secret=excluded.secret, revision=s.revision+1,
          issue=null,since_at=null,notified=false,reminded=false,recovered_at=null where s.revision=$4 returning revision`,
          [...ids, encryptCredentialValue(JSON.stringify(p), key), revision],
        );
        if (!saved.rowCount) throw conflict;
        revision = saved.rows[0].revision;
        await db.query(
          "update accounts.notification_jobs set status='cancelled' where admin_id=$1 and account_id=$2 and status='queued'",
          ids,
        );
      } else throw new ServiceError(422, 'INVALID_ACTION', '操作无效');
    }
    const history = await db.query(
      `select id,channel,event,status,attempts,created_at as "createdAt" from accounts.notification_jobs
      where admin_id=$1 and account_id=$2 order by id desc limit 20`,
      ids,
    );
    return {
      revision,
      wechat: p.wechat,
      email: p.email,
      sender: p.sender,
      recipient: p.recipient,
      history: history.rows,
    };
  });
}
