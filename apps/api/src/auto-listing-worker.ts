import type { Store } from './domain.js';
import { AUTO_LISTING_GENERATION_LEASE_MS, type ListingDraftService } from './auto-listing.js';

export interface AutoListingGenerationWorkerOptions {
  enabled?: boolean;
  pollMs?: number;
  batchSize?: number;
  leaseMs?: number;
  onError?: (error: unknown) => void;
}

export interface AutoListingGenerationPollResult {
  claimed: number;
  succeeded: number;
  failed: number;
}

/**
 * Stage 5 M1: async draft generation worker. Same pollOnce + inFlight
 * pattern as ProductAutomationOrderRefreshWorker — no new queue is invented.
 * A draft is only processed after an atomic claim (claimed_at fencing);
 * a crashed worker's lease expires and another poll picks the draft up.
 */
export class AutoListingGenerationWorker {
  private readonly enabled: boolean;
  private readonly pollMs: number;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly onError: (error: unknown) => void;
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<AutoListingGenerationPollResult>;

  constructor(private readonly store: Store, private readonly service: ListingDraftService, options: AutoListingGenerationWorkerOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.pollMs = Math.max(5_000, options.pollMs ?? 10_000);
    this.batchSize = Math.min(20, Math.max(1, Math.trunc(options.batchSize ?? 5)));
    this.leaseMs = Math.max(60_000, options.leaseMs ?? AUTO_LISTING_GENERATION_LEASE_MS);
    this.onError = options.onError ?? (() => undefined);
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.pollOnce().catch((error) => this.onError(error)); }, this.pollMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async pollOnce(): Promise<AutoListingGenerationPollResult> {
    if (!this.enabled) return { claimed: 0, succeeded: 0, failed: 0 };
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.pollGenerating().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async pollGenerating(): Promise<AutoListingGenerationPollResult> {
    const result: AutoListingGenerationPollResult = { claimed: 0, succeeded: 0, failed: 0 };
    let drafts;
    try {
      drafts = await this.store.listGeneratingListingDrafts(this.batchSize);
    } catch (error) {
      this.onError({ scope: 'auto_listing_generation_list', error });
      return result;
    }
    for (const draft of drafts) {
      let claimed: number | undefined;
      try {
        claimed = await this.store.claimListingDraftForGeneration(draft.id, this.leaseMs);
      } catch (error) {
        this.onError({ scope: 'auto_listing_generation_claim', draftId: draft.id, error });
        continue;
      }
      if (!claimed) continue;
      result.claimed += 1;
      try {
        const processed = await this.service.processGeneration(draft.id, claimed);
        if (processed.status === 'draft') result.succeeded += 1;
        else result.failed += 1;
      } catch (error) {
        result.failed += 1;
        this.onError({ scope: 'auto_listing_generation_process', draftId: draft.id, error });
      }
    }
    return result;
  }
}
