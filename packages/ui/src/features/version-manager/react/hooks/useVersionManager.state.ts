import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { PREVIEW_LOAD_FALLBACK_MS, SEARCH_VISIBLE_THRESHOLD } from '../../constants.js';
import type { VersionManagerPort } from '../../ports.js';
import {
  buildVersionIndex,
  filterVersionsBySearch,
  formatVersionDateTime,
  contentMatchesSelection,
  isRestoreDisabled,
  resolveSelectedVersion,
  restoredFromVersion,
  shouldShowVersionSearch,
  versionSourceLabel,
} from '../../rules.js';
import type { VersionManagerFileRef, VersionRecord } from '../../types.js';
import { useVersionContentCache, useVersionList } from './useVersionManager.history.js';
import { useSelectedContent } from './useVersionManager.content.js';

/** Sub-hooks of `useVersionManager`, split by responsibility; the orchestrator composes them. */

type Translate = (key: string) => string;
type TRef = MutableRefObject<Translate>;
type SetError = Dispatch<SetStateAction<string | null>>;
type ContentCacheRef = MutableRefObject<Map<string, string>>;

/** Search box state + the searchable text for each version. */
export function useVersionSearch<TVersion extends VersionRecord>({ versions, locale, tRef }: {
  versions: TVersion[];
  locale: string;
  tRef: TRef;
}) {
  const [search, setSearch] = useState('');
  const versionById = useMemo(() => buildVersionIndex(versions), [versions]);
  const showSearch = shouldShowVersionSearch({ versionCount: versions.length, threshold: SEARCH_VISIBLE_THRESHOLD });

  const describeVersion = useCallback(
    (version: TVersion): string => {
      const from = restoredFromVersion({ version, versionById });
      return [
        `v${version.version}`,
        `version ${version.version}`,
        version.prompt ?? '',
        version.label ?? '',
        tRef.current(versionSourceLabel({ source: version.source })),
        formatVersionDateTime({ value: version.createdAt, locale }),
        from ? `v${from.version}` : '',
      ]
        .join(' ')
        .toLowerCase();
    },
    [versionById, locale, tRef],
  );

  const visibleVersions = useMemo(
    () => (showSearch ? filterVersionsBySearch({ versions, search, describe: describeVersion }) : versions),
    [showSearch, versions, search, describeVersion],
  );

  return { search, setSearch, versionById, showSearch, describeVersion, visibleVersions };
}

/** Preview-frame readiness, with a safety net for a missed iframe `load` event. */
export function usePreviewFrame(previewDocument: string) {
  const [loadedPreviewDocument, setLoadedPreviewDocument] = useState<string | null>(null);
  const frameReady = loadedPreviewDocument === previewDocument;

  // Safety net: clear a stuck loading overlay if the iframe's `load` event
  // is ever missed.
  useEffect(() => {
    if (!previewDocument || loadedPreviewDocument === previewDocument) return undefined;
    const fallback = setTimeout(() => setLoadedPreviewDocument(previewDocument), PREVIEW_LOAD_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [previewDocument, loadedPreviewDocument]);

  return { frameReady, markFrameLoaded: setLoadedPreviewDocument };
}

interface RestoreDeps<TVersion extends VersionRecord> {
  port: VersionManagerPort<TVersion>;
  fileRef: VersionManagerFileRef;
  selectedVersion: TVersion | null;
  selectedContent: string | null;
  selectedContentMatchesVersion: boolean;
  loadingContent: boolean;
  onRestored: (content: string, version: TVersion) => Promise<void> | void;
  onRestoredCleanly: (() => void) | undefined;
  loadVersions: (preferredId?: string | null) => Promise<void>;
  tRef: TRef;
  contentCacheRef: ContentCacheRef;
  preserveErrorOnNextSelectionRef: MutableRefObject<boolean>;
  setError: SetError;
}

/** Runs the restore; returns true when it completed cleanly (so the caller keeps `restoring` set until the modal closes). */
async function performRestore<TVersion extends VersionRecord>(
  deps: Pick<
    RestoreDeps<TVersion>,
    | 'port'
    | 'fileRef'
    | 'onRestored'
    | 'onRestoredCleanly'
    | 'loadVersions'
    | 'tRef'
    | 'contentCacheRef'
    | 'preserveErrorOnNextSelectionRef'
    | 'setError'
  >,
  selectedVersion: TVersion,
  selectedContent: string,
): Promise<boolean> {
  const { port, fileRef, onRestored, onRestoredCleanly, loadVersions, tRef, contentCacheRef, setError } = deps;
  const result = await port.restoreVersion(fileRef, selectedVersion);
  if (!result) {
    setError(tRef.current('Restore failed.'));
    return false;
  }
  const restoredVersion = result.version ?? selectedVersion;
  await onRestored(selectedContent, restoredVersion);
  if (result.warning) {
    // Seed the cache with the content we already have in hand — it's
    // exactly what was just restored — so the list reload below
    // selects the new version as a cache HIT. Without this, the
    // content-load effect's own fetch-start `setError(null)` (for a
    // legitimate reason: clearing a stale error when starting a new
    // load) would race with and clobber the warning message set right
    // below, once React flushes that effect after this restore
    // completes. Seeding also avoids a pointless refetch of content
    // this hook already has.
    contentCacheRef.current.set(restoredVersion.id, selectedContent);
    deps.preserveErrorOnNextSelectionRef.current = true;
    await loadVersions(restoredVersion.id);
    setError(result.warning.message);
    return false;
  }
  onRestoredCleanly?.();
  return true;
}

/** Restore the selected version; guarded against a disabled/mismatched selection. */
export function useRestore<TVersion extends VersionRecord>({
  port,
  fileRef,
  selectedVersion,
  selectedContent,
  selectedContentMatchesVersion,
  loadingContent,
  onRestored,
  onRestoredCleanly,
  loadVersions,
  tRef,
  contentCacheRef,
  preserveErrorOnNextSelectionRef,
  setError,
}: RestoreDeps<TVersion>) {
  const [restoring, setRestoring] = useState(false);

  const restore = useCallback(async () => {
    if (
      isRestoreDisabled({ selectedVersion, restoring, loadingContent, selectedContentMatchesVersion }) ||
      !selectedVersion ||
      !selectedContent
    ) {
      return;
    }
    setRestoring(true);
    setError(null);
    let handledRestore = false;
    try {
      handledRestore = await performRestore(
        { port, fileRef, onRestored, onRestoredCleanly, loadVersions, tRef, contentCacheRef, preserveErrorOnNextSelectionRef, setError },
        selectedVersion,
        selectedContent,
      );
    } finally {
      if (!handledRestore) setRestoring(false);
    }
  }, [
    selectedVersion, restoring, loadingContent, selectedContentMatchesVersion, selectedContent, port, fileRef,
    onRestored, onRestoredCleanly, loadVersions, tRef, contentCacheRef, preserveErrorOnNextSelectionRef, setError,
  ]);

  return { restoring, restore };
}

/** A ref that always holds the latest translator, so callbacks needn't list `t` as a dependency. */
export function useLatestTranslate(t: Translate): TRef {
  // Latest-ref indirection so the fetch callbacks don't need `t` in
  // their dependency arrays (see this package's documented infinite-loop
  // gotcha for hooks that call useT()/useI18n() from an effect).
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  return tRef;
}

interface VersionSelectionParams<TVersion extends VersionRecord> {
  port: VersionManagerPort<TVersion>;
  fileRef: VersionManagerFileRef;
  currentContent: string | null;
  locale: string;
  tRef: TRef;
  preserveErrorOnNextSelectionRef: MutableRefObject<boolean>;
  setError: SetError;
}

/** The list, search, selected version and its content — everything the sidebar + preview read. */
export function useVersionSelection<TVersion extends VersionRecord>({
  port,
  fileRef,
  currentContent,
  locale,
  tRef,
  preserveErrorOnNextSelectionRef,
  setError,
}: VersionSelectionParams<TVersion>) {
  const { contentCacheRef, currentSeedRef, primeVersionContent, fileRef: scopedFileRef } = useVersionContentCache({ port, fileRef });
  const list = useVersionList({ port, fileRef: scopedFileRef, currentContent, tRef, contentCacheRef, currentSeedRef, setError });
  const searchState = useVersionSearch({ versions: list.versions, locale, tRef });
  const selectedVersion = resolveSelectedVersion({ versions: list.versions, versionById: searchState.versionById, selectedId: list.selectedId });
  const content = useSelectedContent({
    revision: list.revision, selectedId: list.selectedId, currentContent, tRef, contentCacheRef, primeVersionContent, preserveErrorOnNextSelectionRef, setError,
  });
  const selectedContentMatchesVersion = contentMatchesSelection(
    { selectedId: list.selectedId, selectedContentVersionId: content.selectedContentVersionId, selectedContent: content.selectedContent },
  );
  return { ...list, ...searchState, ...content, contentCacheRef, primeVersionContent, selectedVersion, selectedContentMatchesVersion };
}

interface OpenInNewTabParams<TVersion extends VersionRecord> {
  port: VersionManagerPort<TVersion>;
  fileRef: VersionManagerFileRef;
  loadingContent: boolean;
  selectedContentMatchesVersion: boolean;
  selectedContent: string | null;
  selectedVersion: TVersion | null;
}

/** "Open in new tab" action; null when the port can't do it. */
export function useOpenInNewTab<TVersion extends VersionRecord>({
  port,
  fileRef,
  loadingContent,
  selectedContentMatchesVersion,
  selectedContent,
  selectedVersion,
}: OpenInNewTabParams<TVersion>) {
  return useMemo(() => {
    if (!port.openPreviewInNewTab) return null;
    return () => {
      if (loadingContent || !selectedContentMatchesVersion || !selectedContent || !selectedVersion) return;
      port.openPreviewInNewTab!(
        fileRef,
        selectedContent,
        `${fileRef.name} · v${selectedVersion.version}`,
      );
    };
  }, [port, fileRef, loadingContent, selectedContentMatchesVersion, selectedContent, selectedVersion]);
}

/** The resolved preview document, its frame-ready state, and the open-in-new-tab action for the current selection. */
export function useVersionPreview<TVersion extends VersionRecord>(
  { port, fileRef }: Pick<OpenInNewTabParams<TVersion>, 'port' | 'fileRef'>,
  selection: Omit<OpenInNewTabParams<TVersion>, 'port' | 'fileRef'>,
) {
  const { selectedContent } = selection;
  const previewDocument = useMemo(
    () => (selectedContent ? port.resolvePreviewDocument(fileRef, selectedContent) : ''),
    [port, fileRef, selectedContent],
  );
  const frame = usePreviewFrame(previewDocument);
  const openInNewTab = useOpenInNewTab({ port, fileRef, ...selection });
  return { previewDocument, openInNewTab, ...frame };
}
