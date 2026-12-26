import { useCallback, useEffect, useRef, useState } from 'react';
import { toAutoListingError, type AutoListingApi, type AutoListingError } from './api';
import type { ListingDraftGenerateInput, ListingDraftPatch, ListingDraftPublishInput, ListingDraftPublishResult, ListingDraftVM } from './types';

export type AutoListingStep = 'prompt' | 'generating' | 'review' | 'published' | 'failed' | 'archived';

/** Pure step mapping from a draft's server status (unit-tested). */
export function autoListingStepForDraft(draft: ListingDraftVM | undefined): AutoListingStep {
  if (!draft) return 'prompt';
  if (draft.status === 'generating' || draft.status === 'publishing') return 'generating';
  if (draft.status === 'draft' || draft.status === 'ready') return 'review';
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
    setDraft(next);
    setStep(autoListingStepForDraft(next));
    if (next.status === 'failed' && next.errorMessage) {
      setError({ code: next.errorCode ?? 'MODEL_PROVIDER_EMPTY', retryable: true, message: next.errorMessage });
    }
  }, []);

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
      applyDraft(await api.regenerateCopy(current.id));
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
      const updated = await api.regenerateImage(current.id, imageId);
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
      const updated = await api.updateReference(current.id, { links, referencePriceMinor });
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

  const publish = useCallback(async (input: ListingDraftPublishInput = {}) => {
    const current = draftRef.current;
    if (!current) return undefined;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.publish(current.id, input);
      setPublishResult(result);
      applyDraft(result.draft);
      return result;
    } catch (caught) {
      const mapped = toAutoListingError(caught);
      setError(mapped);
      // A blocked publish leaves the draft editable: refresh it so the
      // recorded error and warnings are visible on the review step.
      try { applyDraft(await api.getDraft(current.id)); } catch { /* keep the local draft */ }
      throw mapped;
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  const archive = useCallback(async () => {
    const current = draftRef.current;
    if (!current) return;
    setBusy(true);
    setError(undefined);
    try {
      applyDraft(await api.archive(current.id));
    } catch (caught) {
      setError(toAutoListingError(caught));
    } finally {
      setBusy(false);
    }
  }, [api, applyDraft]);

  const reset = useCallback(() => {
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
