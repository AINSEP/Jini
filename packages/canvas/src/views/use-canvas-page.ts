import { orFallback } from '@jini-ai/core/errors/idioms';
import { useEffect, useMemo, useRef, useState } from 'react';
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

function subscribeLoad({ pageId, store, catalog, signal, setPage }: PageInput & {
  signal: AbortSignal; setPage: (state: PageState) => void;
}): void {
  const unavailable: PageState = { status: 'unavailable' };
  void orFallback<PageState>({
    step: 'canvas-page-load',
    fallback: unavailable,
    work: async () => {
      const page = await store.load({ pageId, signal });
      if (signal.aborted) return unavailable;
      const result = validateCanvas({ value: page.document, catalog });
      return result.ok ? ready({ ...page, document: result.document }) : unavailable;
    },
  }).then(next => {
    if (!signal.aborted) setPage(next);
  });
}

function persistPage({ pageId, store, catalog, state, signal }: PageInput & { state: Ready; signal: AbortSignal }): Promise<Ready | null> {
  return orFallback<Ready | null>({
    step: 'canvas-page-save',
    fallback: null,
    work: async () => {
      const result = await store.save({ pageId, expectedRevision: state.base.revision, document: state.draft });
      return signal.aborted ? null : saveResult({ result, state, catalog });
    },
  });
}

interface PageSession {
  readonly generation: PageInput;
  readonly signal: AbortSignal;
  saving: boolean;
}

function usePageGeneration({ pageId, store, catalog }: PageInput) {
  const generation = useMemo(() => ({ pageId, store, catalog }), [pageId, store, catalog]);
  const [loaded, setLoaded] = useState<{ generation: PageInput; state: PageState }>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const active = useRef<PageSession | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    active.current = { generation, signal, saving: false };
    setSaving(false);
    setError('');
    subscribeLoad({ ...generation, signal, setPage: state => setLoaded({ generation, state }) });
    return () => controller.abort();
  }, [generation]);
  // Never present the outgoing generation's draft as input for the incoming store or catalog.
  const state: PageState = loaded?.generation === generation ? loaded.state : { status: 'loading' };
  const setPage = (state: PageState): void => setLoaded({ generation, state });
  const session = (): PageSession | null => {
    const current = active.current;
    return current?.generation === generation && !current.signal.aborted ? current : null;
  };
  return { state, setPage, error, setError, saving, setSaving, session };
}

export function useCanvasPage({ pageId, store, catalog }: PageInput): PageEditor {
  const { state, setPage, error, setError, saving, setSaving, session } = usePageGeneration({ pageId, store, catalog });

  function apply(edit: CanvasEdit): boolean {
    const current = session();
    if (state.status !== 'ready' || !current || current.saving) return false;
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
    const attempt = session();
    if (state.status !== 'ready' || state.conflict || !attempt || attempt.saving) return;
    attempt.saving = true;
    setSaving(true);
    setError('');
    try {
      const next = await persistPage({ pageId, store, catalog, state, signal: attempt.signal });
      if (attempt.signal.aborted) return;
      if (next) setPage(next);
      else setError('Could not save this page. Your draft is still open.');
    } finally {
      if (!attempt.signal.aborted) {
        attempt.saving = false;
        setSaving(false);
      }
    }
  }

  function discardDraft(): void {
    if (state.status !== 'ready' || !state.conflict || !session()) return;
    const result = validateCanvas({ value: state.conflict.document, catalog });
    if (!result.ok) {
      setError('The newer revision does not match the active component catalog.');
      return;
    }
    setPage(ready({ ...state.conflict, document: result.document }));
    setError('');
  }

  return { state, saving: state.status === 'ready' && saving, error, apply, save, discardDraft };
}
