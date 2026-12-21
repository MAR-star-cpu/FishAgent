import { classifyXianyuFailure } from './xianyu-account-health.js';
import type { Store } from './domain.js';
import type { AuthService } from './services.js';
import type { PasswordLoginService } from './password-login.js';
import { randomUUID } from 'node:crypto';

export class PasswordReloginWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = true;
  private readonly owner = randomUUID();
  constructor(private readonly store: Store, private readonly auth: AuthService, private readonly login: PasswordLoginService,
    private readonly checkCookie: (adminId: string, accountId: string) => Promise<{ success: boolean; accountInvalid?: boolean; errorCode?: string }>,
    private readonly reconnect: (adminId: string, accountId: string) => Promise<void>, private readonly pollMs = 15_000) {}
  start() { if (!this.stopped) return; this.stopped = false; this.timer = setInterval(() => void this.tick().catch(() => undefined), this.pollMs); this.timer.unref(); void this.tick().catch(() => undefined); }
  tick() {
    if (this.running) return this.running;
    this.running = this.scan().finally(() => { this.running = undefined; }); return this.running;
  }
  private async scan() {
    const repo = this.login.vault.repository;
    for (const row of await repo.due(Date.now(), 20)) {
      if (this.stopped) return;
      let claimed = false;
      try {
        await this.auth.assertActorAccess(row.adminId);
        const account = await this.store.getAccount(row.adminId, row.accountId);
        const scope = (await this.store.listScopes(row.adminId)).some(s => s.accountId === row.accountId && s.scope === 'manage');
        const credential = await this.store.getCredential(row.adminId, row.accountId);
        if (!account || !scope || account.status === 'disabled' || !credential || credential.status === 'revoked') {
          await repo.settle(row, Date.now(), 'PASSWORD_RECOVERY_ACCESS_DISABLED', true); continue;
        }
        // Leave the saved secret available for an explicit user retry.
        if (account.riskEpisode || account.status === 'verification_required') {
          await repo.settle(row, Date.now() + 30 * 60_000, 'PASSWORD_SECURITY_VERIFICATION_REQUIRED');
          continue;
        }
        const expired = credential.status === 'expired' || account.status === 'expired';
        const offline = ['disconnected', 'failed'].includes(account.transportStatus ?? '')
          && Date.parse(account.transportSeenAt ?? account.updatedAt) < Date.now() - 90_000;
        if (!expired && !offline) { await repo.settle(row, Date.now() + 30_000); continue; }
        if (!expired) {
          // Cookie verification and listener replacement are outside
          // PasswordLoginService's own recovery lease. Claim this section so
          // separate worker processes cannot reconnect the same account at
          // the same time. Password recovery below acquires its own lease.
          claimed = await repo.claim(row.accountId, this.owner, Date.now() + 120_000);
          if (!claimed) continue;
          const pending = await repo.get(row.adminId, row.accountId);
          if (!pending?.enabled || pending.version !== row.version || pending.nextAttemptAt > Date.now()) continue;
          const generation = credential.generation;
          const checked = await this.checkCookie(row.adminId, row.accountId);
          if (this.stopped || !await repo.renew(row.accountId, this.owner, Date.now() + 120_000)) continue;
          await this.auth.assertActorAccess(row.adminId);
          const latest = await this.store.getAccount(row.adminId, row.accountId);
          const current = await this.store.getCredential(row.adminId, row.accountId);
          if (!latest || latest.status === 'disabled' || !current || current.status === 'revoked'
            || current.generation !== generation || latest.transportStatus === 'connected'
            || !(await this.store.listScopes(row.adminId)).some(s => s.accountId === row.accountId && s.scope === 'manage')) continue;
          if (latest.riskEpisode || latest.status === 'verification_required'
            || classifyXianyuFailure(checked).kind === 'verification_required') {
            await repo.settle(row, Date.now() + 30 * 60_000, 'PASSWORD_SECURITY_VERIFICATION_REQUIRED');
            continue;
          }
          if (checked.success && current.status === 'active' && latest.status !== 'expired') {
            await this.reconnect(row.adminId, row.accountId); await repo.settle(row, Date.now() + 90_000); continue;
          }
          if (!checked.accountInvalid && !/SESSION_EXPIRED|CREDENTIAL_MISSING|LOGIN.*INVALID/.test(checked.errorCode ?? '')) {
            await repo.settle(row, this.retryAt(row), 'PASSWORD_RECOVERY_COOKIE_CHECK_PENDING'); continue;
          }
        }
        if (claimed) {
          await repo.release(row.accountId, this.owner);
          claimed = false;
        }
        if (!this.stopped) await this.login.recover(row);
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : error instanceof Error ? error.message : '';
        if (/BUSY/.test(code)) continue;
        await repo.settle(row, this.retryAt(row), 'PASSWORD_RECOVERY_FAILED', /FORBIDDEN|UNAUTHENTICATED|INVITE_ACCESS|SECRET_INVALID/.test(code)).catch(() => undefined);
      } finally {
        if (claimed) await repo.release(row.accountId, this.owner).catch(() => undefined);
      }
    }
  }
  private retryAt(row: { attempts: number }): number {
    return Date.now() + Math.min(5 * 60_000, 15_000 * 2 ** Math.min(5, row.attempts));
  }
  async stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); await this.running; }
}
