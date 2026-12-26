import { describe, expect, it } from 'vitest';
import { autoListingStepForDraft } from './controller';
import type { ListingDraftVM } from './types';

function draftWith(status: ListingDraftVM['status']): ListingDraftVM {
  return {
    id: 'draft-1',
    accountId: 'acc-1',
    promptText: '耳机',
    imageMode: 'own',
    warnings: [],
    status,
    generationVersion: 1,
    imageGenerationCount: 0,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    images: [],
  };
}

describe('autoListingStepForDraft', () => {
  it('maps each server status to exactly one wizard step', () => {
    expect(autoListingStepForDraft(undefined)).toBe('prompt');
    expect(autoListingStepForDraft(draftWith('generating'))).toBe('generating');
    expect(autoListingStepForDraft(draftWith('publishing'))).toBe('generating');
    expect(autoListingStepForDraft(draftWith('draft'))).toBe('review');
    expect(autoListingStepForDraft(draftWith('ready'))).toBe('review');
    expect(autoListingStepForDraft(draftWith('publish_unknown'))).toBe('publish_unknown');
    expect(autoListingStepForDraft(draftWith('published'))).toBe('published');
    expect(autoListingStepForDraft(draftWith('failed'))).toBe('failed');
    // N-2 (stage 6 fix): archived is its own step, not the failure panel.
    expect(autoListingStepForDraft(draftWith('archived'))).toBe('archived');
  });
});
