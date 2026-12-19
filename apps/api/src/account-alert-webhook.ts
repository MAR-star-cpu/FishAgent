import type { Store } from './domain.js';

type AccountAlertWebhookConfig = {
  url?: string;
  timeoutMs: number;
};

export class AccountAlertWebhookNotifier {
  private inFlight?: Promise<number>;

  constructor(private readonly store: Store, private readonly config: AccountAlertWebhookConfig) {}

  async pollOnce(limit = 20): Promise<number> {
    if (!this.config.url) return 0;
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.deliver(limit).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async deliver(limit: number): Promise<number> {
    const candidates = await this.store.listAccountAlertWebhookCandidates(limit);
    let delivered = 0;
    for (const alert of candidates) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
        try {
          const response = await fetch(this.config.url!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: `account.${alert.eventType}`,
              accountId: alert.accountId,
              episode: alert.episode,
              occurredAt: alert.createdAt,
            }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`HTTP_${response.status}`);
        } finally {
          clearTimeout(timer);
        }
        if (await this.store.markAccountAlertWebhookSent(alert.id)) delivered += 1;
      } catch (error) {
        const code = error instanceof Error && error.name === 'AbortError' ? 'WEBHOOK_TIMEOUT' : error instanceof Error ? error.message : 'WEBHOOK_FAILED';
        const delayMs = Math.min(15 * 60_000, 2 ** Math.min(alert.attempts, 7) * 5_000);
        await this.store.markAccountAlertWebhookRetry(alert.id, code, new Date(Date.now() + delayMs).toISOString());
      }
    }
    return delivered;
  }
}
