import { useCallback, useEffect, useRef, useState } from 'react';
import { toAutoListingError, type AutoListingApi, type AutoListingError } from './api';
import type { ListingDraftGenerateInput, ListingDraftPatch, ListingDraftPublishInput, ListingDraftPublishResult, ListingDraftVM } from './types';

export type AutoListingStep = 'prompt' | 'generating' | 'review' | 'publish_unknown' | 'published' | 'failed' | 'archived';

/** Pure step mapping from a draft's server status (unit-tested). */
export function autoListingStepForDraft(draft: ListingDraftVM | undefined): AutoListingStep {
  if (!draft) return 'prompt';
  if (draft.status === 'generating' || draft.status === 'publishing') return 'generating';
  if (draft.status === 'draft' || draft.status === 'ready') return 'review';
  if (draft.status === 'publish_unknown') return 'publish_unknown';
  if (draft.status === 'published') return 'published';
  // Stage 6 M2 (N-2 fix): an archived draft is its own step — it used to
  // fall through to 'failed' and show "草稿生成失败：未知错误".
  if (draft.status === 'archived') return 'archived';
  return 'failed';
}

export interface UseAutoListingControllerOptions {
  api: AutoListingApi;
  accountId: string;
  pollMs?: number;
}

export function useAutoListingController({ api, accountId, pollMs = 2000 }: UseAutoListingControllerOptions) {
  const [draft, setDraft] = useState<ListingDraftVM | undefined>();
  const [step, setStep] = useState<AutoListingStep>('prompt');
  const [error, setError] = useState<AutoListingError | undefined>();
  const [busy, setBusy] = useState(false);
  const [publishResult, setPublishResult] = useState<ListingDraftPublishResult | undefined>();
  const [imageDataUrls, setImageDataUrls] = useState<Record<string, string>>({});
  const [regeneratingImageId, setRegeneratingImageId] = useState<string | undefined>();
  const draftRef = useRef<ListingDraftVM | undefined>(undefined);
  draftRef.current = draft;

  const applyDraft = useCallback((next: ListingDraftVM) => {
    draftRef.current = next;
    setDraft(next);
    setStep(autoListingStepForDraft(next));
    if (next.status === 'failed' && next.errorMessage) {
      setError({ code: next.errorCode ?? 'MODEL_PROVIDER_EMPTY', retryable: true, message: next.errorMessage });
    }
  }, []);

  const resume = useCallback(async (draftId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.getDraft(draftId);
      if (next.accountId !== accountId) throw new Error('草稿与当前账号不符');
      setImageDataUrls({});
      setPublishResult(undefined);
      applyDraft(next);
    } catch (caught) {
      setError(toAutoListingError(caught));
    } finally { setBusy(false); }
  }, [accountId, api, applyDraft]);

  // Poll while the draft is generating; the worker fills the copy in.
  useEffect(() => {
    if (!draft || (draft.status !== 'generating' && draft.status !== 'publishing')) return;
    let stopped = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const fresh = await api.getDraft(draft.id);
          if (stopped) return;
          applyDraft(fresh);
        } catch (caught) {
          if (!stopped) setError(toAutoListingError(caught));
        }
      })();
    }, pollMs);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [api, draft, pollMs, applyDraft]);

  // Lazily load image data URLs once the draft reaches review.
  useEffect(() => {
    if (!draft || draft.status !== 'draft') return;
    for (const image of draft.images) {
      if (image.source === 'reference' || image.dataUrl || imageDataUrls[image.id]) continue;
      void (async () => {
        try {
          const loaded = await api.getDraftImage(draft.id, image.id);
          setImageDataUrls((previous) => ({ ...previous, [image.id]: loaded.dataUrl }));
        } catch {
          // A missing preview never blocks the review step; publish re-reads from storage.
        }
      })();
    }
  }, [api, draft, imageDataUrls]);

  const generate = useCallback(async (input: Omit<ListingDraftGenerateInput, 'accountId'>) => {
    setBusy(true);
    setError(undefined);
    setPublishResult(undefined);
    try {
      const created = await api.generate({ ...input, accountId });
      applyDraft(created);
      return created;
    } catch (caught) {
      const mapped = toAutoListingError(caught);
      setError(mapped);
      setStep('failed');
      throw mapped;
    } finally {
      setBusy(false);
    }
  }, [api, accountId, applyDraft]);

  const regenerateCopy = useCallback(async () => {
    const current = draftRef.current;
    if (!current) return;
    setBusy(true);
    setError(undefined);
    try {
      applyDraft(await api.regenerateCopy(current.id, { expectedGenerationVersion: current.generationVersion }));
    } catch (caught) {
      setError(toAutoListingError(caught));
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  /**
   * Stage 6 M2: regenerate one AI image (imageId) or append one AI image
   * (no imageId — the retry path when the initial generation failed).
   * Only that image's preview is reloaded; other images, copy and price
   * are untouched. While one image regenerates, its button is disabled.
   */
  const regenerateImage = useCallback(async (imageId?: string) => {
    const current = draftRef.current;
    if (!current) return undefined;
    setRegeneratingImageId(imageId ?? '__append__');
    setError(undefined);
    try {
      const updated = await api.regenerateImage(current.id, imageId, { expectedGenerationVersion: current.generationVersion });
      if (imageId) {
        setImageDataUrls((previous) => {
          const next = { ...previous };
          delete next[imageId];
          return next;
        });
      }
      applyDraft(updated);
      return updated;
    } catch (caught) {
      setError(toAutoListingError(caught));
      return undefined;
    } finally {
      setRegeneratingImageId(undefined);
    }
  }, [api, applyDraft]);

  const saveDraft = useCallback(async (patch: ListingDraftPatch) => {
    const current = draftRef.current;
    if (!current) return undefined;
    setBusy(true);
    setError(undefined);
    try {
      const updated = await api.updateDraft(current.id, patch, { expectedGenerationVersion: current.generationVersion });
      applyDraft(updated);
      return updated;
    } catch (caught) {
      const mapped = toAutoListingError(caught);
      setError(mapped);
      throw mapped;
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  const updateReference = useCallback(async (links: string[], referencePriceMinor?: number) => {
    const current = draftRef.current;
    if (!current) return undefined;
    setBusy(true);
    setError(undefined);
    try {
      const updated = await api.updateReference(current.id, { links, referencePriceMinor }, { expectedGenerationVersion: current.generationVersion });
      applyDraft(updated);
      return updated;
    } catch (caught) {
      const mapped = toAutoListingError(caught);
      setError(mapped);
      throw mapped;
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  const publishAttempt = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const publishing = useRef(false);
  const publish = useCallback(async (input: ListingDraftPublishInput, edits: ListingDraftPatch | undefined) => {
    const current = draftRef.current;
    if (!current || publishing.current || !['draft', 'ready'].includes(current.status)) return undefined;
    publishing.current = true;
    setBusy(true);
    setError(undefined);
    let attempted = false;
    try {
      const saved = edits ? await api.updateDraft(current.id, edits, { expectedGenerationVersion: current.generationVersion }) : current;
      if (edits) {
        applyDraft(saved);
        if (saved.title !== edits.title || saved.description !== edits.description || saved.priceMinor !== edits.priceMinor) {
          setError({ code: 'REVIEW_SAVED_DRAFT', message: '保存时已调整文案，请核对更新后的草稿再发布。', retryable: false });
          return undefined;
        }
      }
      const body = { ...input, expectedGenerationVersion: saved.generationVersion };
      const fingerprint = JSON.stringify([current.id, body]);
      if (publishAttempt.current?.fingerprint !== fingerprint) {
        publishAttempt.current = { fingerprint, key: `auto-listing-publish-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}` };
      }
      attempted = true;
      const result = await api.publish(current.id, body, { idempotencyKey: publishAttempt.current.key });
      setPublishResult(result);
      applyDraft(result.draft);
      return result;
    } catch (caught) {
      const mapped = toAutoListingError(caught);
      setError(mapped);
      // Never pair a newer revision with stale local form fields. Conflicts
      // require an explicit reload. Lost responses must read server state.
      if (attempted && mapped.code !== 'DRAFT_VERSION_CONFLICT') {
        try {
          const latest = await api.getDraft(current.id);
          if (latest.status !== 'draft' || latest.generationVersion === draftRef.current?.generationVersion) applyDraft(latest);
          if (latest.status === 'published') setError(undefined);
        } catch { /* retain this attempt key and the local draft */ }
      }
      throw mapped;
    } finally {
      publishing.current = false;
      setBusy(false);
    }
  }, [api, applyDraft]);

  const archive = useCallback(async () => {
    const current = draftRef.current;
    if (!current) return;
    setBusy(true);
    setError(undefined);
    try {
      applyDraft(await api.archive(current.id, { expectedGenerationVersion: current.generationVersion }));
    } catch (caught) {
      setError(toAutoListingError(caught));
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  const reset = useCallback(() => {
    draftRef.current = undefined;
    setDraft(undefined);
    setPublishResult(undefined);
    setError(undefined);
    setImageDataUrls({});
    setStep('prompt');
  }, []);

  return {
    draft,
    step,
    error,
    busy,
    regeneratingImageId,
    publishResult,
    imageDataUrls,
    generate,
    resume,
    regenerateCopy,
    regenerateImage,
    saveDraft,
    updateReference,
    publish,
    archive,
    reset,
    setError,
  };
}
