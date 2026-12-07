import { useEffect, useRef, useState } from 'react';
import { editCanvas, rebaseCanvas, validateCanvas, type CanvasCatalog, type CanvasDocument, type CanvasEdit } from './core/index.js';
import type { CanvasPageRevision, CanvasPageStorePort, CanvasSaveResult } from './ports.js';

interface Ready {
  readonly status: 'ready';
  readonly base: CanvasPageRevision;
  readonly draft: CanvasDocument;
  readonly conflict?: CanvasPageRevision;
  readonly rebased?: boolean;
}

type PageState = Ready | { readonly status: 'loading' | 'unavailable' };

interface PageInput {
  readonly pageId: string;
  readonly store: CanvasPageStorePort;
  readonly catalog: CanvasCatalog;
}

interface PageEditor {
  readonly state: PageState;
  readonly saving: boolean;
  readonly error: string;
  readonly apply: (edit: CanvasEdit) => boolean;
  readonly save: () => Promise<void>;
  readonly discardDraft: () => void;
}

function ready(page: CanvasPageRevision): Ready {
  return { status: 'ready', base: page, draft: page.document };
}

function saveResult({ result, state, catalog }: { result: CanvasSaveResult; state: Ready; catalog: CanvasCatalog }): Ready {
  if (result.status === 'saved') return ready(result.page);
  const { current } = result;
  const rebased = rebaseCanvas({ base: state.base.document, local: state.draft, remote: current.document, catalog });
  if (!rebased.ok) return { ...state, conflict: current };
  // A stale write never retries itself, even if the changes can be combined cleanly.
  return { ...ready(current), draft: rebased.document, rebased: true };
}

function subscribeLoad({ pageId, store, catalog, setPage }: PageInput & { setPage: (state: PageState) => void }): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  setPage({ status: 'loading' });
  void store.load({ pageId, signal }).then(page => {
    if (signal.aborted) return;
    const result = validateCanvas({ value: page.document, catalog });
    setPage(result.ok ? ready({ ...page, document: result.document }) : { status: 'unavailable' });
  }).catch(() => {
    if (!signal.aborted) setPage({ status: 'unavailable' });
  });
  return () => controller.abort();
}

export function useCanvasPage({ pageId, store, catalog }: PageInput): PageEditor {
  const [state, setPage] = useState<PageState>({ status: 'loading' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => subscribeLoad({ pageId, store, catalog, setPage }), [pageId, store, catalog]);

  function apply(edit: CanvasEdit): boolean {
    if (state.status !== 'ready' || inFlight.current) return false;
    const result = editCanvas({ document: state.draft, catalog, edit });
    if (!result.ok) {
      setError(`Page edit rejected (${result.issue.code}).`);
      return false;
    }
    setPage({ ...state, draft: result.document });
    setError('');
    return true;
  }

  async function save(): Promise<void> {
    if (state.status !== 'ready' || state.conflict || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      const result = await store.save({ pageId, expectedRevision: state.base.revision, document: state.draft });
      setPage(saveResult({ result, state, catalog }));
    } catch {
      setError('Could not save this page. Your draft is still open.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function discardDraft(): void {
    if (state.status !== 'ready' || !state.conflict) return;
    const result = validateCanvas({ value: state.conflict.document, catalog });
    if (!result.ok) {
      setError('The newer revision does not match the active component catalog.');
      return;
    }
    setPage(ready({ ...state.conflict, document: result.document }));
    setError('');
  }

  return { state, saving, error, apply, save, discardDraft };
}
