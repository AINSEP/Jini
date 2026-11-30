import { useEffect, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

type ContentCacheRef = MutableRefObject<Map<string, string>>;

interface SelectedContentDeps {
  revision: number;
  selectedId: string | null;
  currentContent: string | null;
  tRef: MutableRefObject<(key: string) => string>;
  contentCacheRef: ContentCacheRef;
  primeVersionContent: (versionId: string) => Promise<void>;
  preserveErrorOnNextSelectionRef: MutableRefObject<boolean>;
  setError: Dispatch<SetStateAction<string | null>>;
}

interface ContentState {
  owner: ContentCacheRef;
  content: string | null;
  versionId: string | null;
  loading: boolean;
}

type SelectionEffect = SelectedContentDeps & { setState: Dispatch<SetStateAction<ContentState>> };

function showContent({ setState, contentCacheRef, content, versionId }: Pick<SelectionEffect, 'setState' | 'contentCacheRef'> & {
  content: string | null;
  versionId: string | null;
}) {
  setState({ owner: contentCacheRef, content, versionId, loading: false });
}

function loadMissingContent(deps: SelectionEffect & { selectedId: string }) {
  const { selectedId, contentCacheRef, primeVersionContent, tRef, setError, setState } = deps;
  // Cache miss: keep the previous preview mounted (don't clear
  // `selectedContent`) so switching versions never blanks to empty while
  // the loading overlay covers it.
  //
  // No `preserveErrorOnNextSelectionRef` check here (unlike the cache-hit
  // branch below): the only caller that sets that flag (`restore`'s
  // warning branch) always seeds the cache for the version it switches
  // to first, so that switch can only ever land in the cache-HIT branch
  // below — this branch genuinely cannot run with the flag set. A real
  // cache-miss always means a genuinely new fetch starting, which should
  // unconditionally clear a stale error.
  let cancelled = false;
  setState((previous) => ({ ...previous, loading: true }));
  setError(null);
  void primeVersionContent(selectedId).then(() => {
    if (cancelled) return;
    const next = contentCacheRef.current.get(selectedId);
    showContent({ ...deps, content: next ?? null, versionId: next === undefined ? null : selectedId });
    if (next === undefined) setError(tRef.current('Couldn’t load this version’s preview.'));
  });
  return () => { cancelled = true; };
}

function selectContent(deps: SelectionEffect) {
  const { selectedId, contentCacheRef, preserveErrorOnNextSelectionRef, setError } = deps;
  if (!selectedId) {
    showContent({ ...deps, content: null, versionId: null });
    return undefined;
  }
  const cached = contentCacheRef.current.get(selectedId);
  if (cached === undefined) return loadMissingContent({ ...deps, selectedId });
  showContent({ ...deps, content: cached, versionId: selectedId });
  const preserveError = preserveErrorOnNextSelectionRef.current;
  preserveErrorOnNextSelectionRef.current = false;
  if (!preserveError) setError(null);
  return undefined;
}

/** Loads the selected preview while refusing to display another file's body. */
export function useSelectedContent(deps: SelectedContentDeps) {
  const { revision, selectedId, currentContent, contentCacheRef, primeVersionContent, preserveErrorOnNextSelectionRef, setError, tRef } = deps;
  const [state, setState] = useState<ContentState>(() => ({
    owner: contentCacheRef, content: currentContent, versionId: null, loading: false,
  }));
  useEffect(() => selectContent({
    revision, selectedId, currentContent: null, contentCacheRef, primeVersionContent, preserveErrorOnNextSelectionRef, setError, tRef, setState,
  }), [revision, primeVersionContent, selectedId, contentCacheRef, preserveErrorOnNextSelectionRef, setError, tRef]);
  // Mask synchronously during render; waiting for an effect would expose the old scope for one commit.
  const owned = state.owner === contentCacheRef;
  return {
    selectedContent: owned ? state.content : null,
    selectedContentVersionId: owned ? state.versionId : null,
    loadingContent: owned && state.loading,
  };
}
