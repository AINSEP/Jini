import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { VersionManagerPort } from '../../ports.js';
import { sortVersionsDescending } from '../../rules.js';
import type { VersionManagerFileRef, VersionRecord } from '../../types.js';

type ContentCacheRef = MutableRefObject<Map<string, string>>;
type SetError = Dispatch<SetStateAction<string | null>>;

/** An untyped host response must be safe for sorting, searching and rendering. */
function isVersionRecord({ value }: { value: unknown }): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return validIdentity({ record }) && validMetadata({ record });
}

function validIdentity({ record }: { record: Record<string, unknown> }): boolean {
  return typeof record.id === 'string' && record.id.trim().length > 0
    && typeof record.version === 'number' && Number.isFinite(record.version)
    && typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
    && typeof record.current === 'boolean'
    && typeof record.source === 'string' && ['ai', 'manual', 'restore'].includes(record.source);
}

function validMetadata({ record }: { record: Record<string, unknown> }): boolean {
  return (record.label === undefined || typeof record.label === 'string')
    && [record.prompt, record.restoreFromVersionId].every((value) => value == null || typeof value === 'string');
}

function isVersionList({ value }: { value: unknown }): boolean {
  if (!Array.isArray(value) || !Array.from(value).every((record) => isVersionRecord({ value: record }))) return false;
  // Duplicate IDs would make the sidebar selection and cache refer to different records.
  return new Set(value.map((record: VersionRecord) => record.id)).size === value.length;
}

/** A cache belongs to a host port and logical file, rather than a version ID alone. */
export function useVersionContentCache<TVersion extends VersionRecord>({ port, fileRef }: {
  port: VersionManagerPort<TVersion>;
  fileRef: VersionManagerFileRef;
}) {
  const { scopeId, name } = fileRef;
  const scope = useMemo(() => ({
    fileRef: { scopeId, name },
    contentCacheRef: { current: new Map<string, string>() },
    currentSeedRef: { current: undefined as string | null | undefined },
    pending: new Map<string, Promise<void>>(),
  }), [port, scopeId, name]);
  // Priming is deduped across hover-prefetch racing the click that selects it.
  const primeVersionContent = useCallback((versionId: string): Promise<void> => {
    const { contentCacheRef, pending } = scope;
    if (contentCacheRef.current.has(versionId)) return Promise.resolve();
    const existing = pending.get(versionId);
    if (existing) return existing;
    // Capture this scope's maps: an old response must never write into a new file's cache.
    const request = Promise.resolve().then(() => port.fetchVersionContent(scope.fileRef, versionId))
      .then((content) => {
        if (typeof content === 'string' && !contentCacheRef.current.has(versionId)) {
          contentCacheRef.current.set(versionId, content);
        }
      })
      .catch(() => {})
      .finally(() => { pending.delete(versionId); });
    pending.set(versionId, request);
    return request;
  }, [port, scope]);
  return { ...scope, primeVersionContent };
}

interface VersionListDeps<TVersion extends VersionRecord> {
  port: VersionManagerPort<TVersion>;
  fileRef: VersionManagerFileRef;
  currentContent: string | null;
  tRef: MutableRefObject<(key: string) => string>;
  contentCacheRef: ContentCacheRef;
  currentSeedRef: MutableRefObject<string | null | undefined>;
  setError: SetError;
}

interface HistoryState<TVersion extends VersionRecord> {
  owner: ContentCacheRef;
  versions: TVersion[];
  selectedId: string | null;
  loading: boolean;
  historyFailed: boolean;
  revision: number;
}

function emptyHistory<TVersion extends VersionRecord>({ owner }: { owner: ContentCacheRef }): HistoryState<TVersion> {
  return { owner, versions: [], selectedId: null, loading: true, historyFailed: false, revision: 0 };
}

function prepareHistory<TVersion extends VersionRecord>({ versions, preferredId, currentContent, contentCacheRef, currentSeedRef }: {
  versions: TVersion[];
  preferredId?: string | null | undefined;
  currentContent: string | null;
  contentCacheRef: ContentCacheRef;
  currentSeedRef: MutableRefObject<string | null | undefined>;
}) {
  const sorted = sortVersionsDescending(versions);
  const current = sorted.find((version) => version.current);
  // A changed host body is authoritative even if the current version ID is unchanged.
  // An unchanged body may lag a just-restored version; preserve its explicitly seeded preview.
  const replaceSeed = currentSeedRef.current !== currentContent;
  if (current && currentContent !== null && (replaceSeed || !contentCacheRef.current.has(current.id))) {
    contentCacheRef.current.set(current.id, currentContent);
  }
  currentSeedRef.current = currentContent;
  const selected = sorted.find((version) => version.id === preferredId) ?? current ?? sorted[0];
  return { versions: sorted, selectedId: selected?.id ?? null };
}

/** Request generations fence successes, failures and unmounts, including same-file refreshes. */
export function useVersionList<TVersion extends VersionRecord>(deps: VersionListDeps<TVersion>) {
  const { port, fileRef, currentContent, tRef, contentCacheRef, currentSeedRef, setError } = deps;
  const [state, setState] = useState(() => emptyHistory<TVersion>({ owner: contentCacheRef }));
  const generation = useRef(0);
  const lifecycle = useMemo(() => ({}), [contentCacheRef, currentContent]);
  const active = useRef<object | null>(lifecycle);
  const loadVersions = useCallback(async (preferredId?: string | null) => {
    if (active.current !== lifecycle) return;
    const request = ++generation.current;
    setState((previous) => ({
      ...(previous.owner === contentCacheRef ? previous : emptyHistory<TVersion>({ owner: contentCacheRef })),
      loading: true, historyFailed: false,
    }));
    setError(null);
    try {
      const versions = await port.listVersions(fileRef);
      if (request !== generation.current || active.current !== lifecycle) return;
      if (!versions || !isVersionList({ value: versions })) throw new Error('Invalid version history response');
      const next = prepareHistory({ versions, preferredId, currentContent, contentCacheRef, currentSeedRef });
      setState({ ...next, owner: contentCacheRef, loading: false, historyFailed: false, revision: request });
    } catch {
      if (request !== generation.current || active.current !== lifecycle) return;
      // Transport errors can contain credentials and private paths; only translated copy crosses this seam.
      setError(tRef.current('Couldn’t load version history.'));
      setState((previous) => ({ ...previous, loading: false, historyFailed: true }));
    }
  }, [port, fileRef, currentContent, tRef, contentCacheRef, currentSeedRef, setError, lifecycle]);
  // Re-fetch when currentContent changes: the fresh list identifies which current version to seed.
  useEffect(() => {
    active.current = lifecycle;
    void loadVersions();
    return () => { active.current = null; generation.current += 1; };
  }, [loadVersions, lifecycle]);
  const setSelectedId = useCallback((id: string | null) => {
    setState((previous) => ({ ...previous, selectedId: id }));
  }, []);
  const visible = state.owner === contentCacheRef ? state : emptyHistory<TVersion>({ owner: contentCacheRef });
  const retryHistory = useCallback(() => loadVersions(visible.selectedId), [loadVersions, visible.selectedId]);
  return { ...visible, setSelectedId, loadVersions, retryHistory };
}
