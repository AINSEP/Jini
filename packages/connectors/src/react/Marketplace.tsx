import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { marketplaceListings } from '../catalog/marketplace.js';
import { createRegistryClient, type RegistryClient, type RegistryPage } from '../catalog/registry-client.js';
import { ConnectorError, type ConnectorErrorCode } from '../core/errors.js';
import type { ConnectorFolderPort, ConnectorFolderRow, ConnectorListing } from '../ports/index.js';
import { ConnectorFailure } from './ConnectorFilesForm.js';
import type { ResolvedConnectorsCopy } from './copy.js';
import type { ConnectorErrorText } from './error-text.js';

function createBrowserRegistryClient(fetchEndpoint: typeof globalThis.fetch = globalThis.fetch): RegistryClient {
  return createRegistryClient({ fetch: ({ url, signal }) => fetchEndpoint(url, { signal: signal ?? null }) });
}
const emptyRows: readonly ConnectorFolderRow[] = [];
const emptyFolder: ConnectorFolderPort = { list: () => emptyRows, subscribe: () => () => undefined };

export function useFolderRows(folder: ConnectorFolderPort = emptyFolder): readonly ConnectorFolderRow[] {
  return useSyncExternalStore(folder.subscribe, folder.list, folder.list);
}

export function FolderFailures({ rows, errorText }: { rows: readonly ConnectorFolderRow[]; errorText?: ConnectorErrorText | undefined }) {
  // The folder port reports plain strings; the host's wording is keyed by the same codes.
  const text = (code: string, message: string) => {
    const known = code as ConnectorErrorCode;
    return errorText?.(known, new ConnectorError({ code: known, message })) ?? message;
  };
  return (
    <>
      {rows.map((row) => 'code' in row
        ? <p role="alert" key={row.file}>{row.file}: {text(row.code, row.message)} <code>{row.code}</code></p>
        : null)}
    </>
  );
}

export interface MarketplaceProps {
  readonly folder?: ConnectorFolderPort;
  readonly registry?: RegistryClient;
  readonly fetchEndpoint?: typeof globalThis.fetch;
}

function registryFailure(cause: unknown): ConnectorError {
  // Injected registry ports can fail without the standard connector error.
  if (cause instanceof ConnectorError) return cause;
  return new ConnectorError({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE', message: 'Could not load Marketplace results from the MCP Registry' });
}

function RegistryFailure({ error, copy, errorText, onRetry }: {
  error: ConnectorError | undefined;
  copy: ResolvedConnectorsCopy;
  errorText: ConnectorErrorText | undefined;
  onRetry: () => void;
}) {
  if (error === undefined) return null;
  return (
    <div className="jini-connectors-page__error">
      <ConnectorFailure error={error} errorText={errorText} />
      <button type="button" onClick={onRetry}>{copy.retryAction}</button>
    </div>
  );
}

export function Marketplace({
  folder,
  registry,
  fetchEndpoint,
  copy,
  curated = [],
  errorText,
  renderListings,
  useFolderRowsHook = useFolderRows,
}: MarketplaceProps & {
  copy: ResolvedConnectorsCopy;
  errorText?: ConnectorErrorText | undefined;
  curated?: readonly ConnectorListing[];
  renderListings: (listings: readonly ConnectorListing[]) => React.ReactNode;
  useFolderRowsHook?: typeof useFolderRows;
}) {
  const client = useMemo(() => registry ?? createBrowserRegistryClient(fetchEndpoint), [registry, fetchEndpoint]);
  const folderRows = useFolderRowsHook(folder);
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<RegistryPage[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<ConnectorError>();
  // Retry re-reads the same query and page, so it needs a change of its own to run the read again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      const query = { search: search.trim(), ...(cursor === undefined ? {} : { cursor }) };
      void client.list(query).then(
        (page) => {
          // Ignore results from a previous query and append only explicit pagination requests.
          if (!active) return;
          setPages((previous) => cursor === undefined ? [page] : [...previous, page]);
          setBusy(false);
        },
        (cause: unknown) => {
          // Errors from an old query must also stay out of the current view.
          if (!active) return;
          setFailure(registryFailure(cause));
          setBusy(false);
        },
      );
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [client, search, cursor, attempt]);

  const next = pages.at(-1)?.nextCursor;
  const listings = marketplaceListings({ curated, folder: folderRows, registry: pages.flatMap((page) => page.listings), search });
  return (
    <div>
      <input type="search" aria-label={copy.searchPlaceholder} placeholder={copy.searchPlaceholder} value={search}
        onChange={(event) => {
          setPages([]);
          setCursor(undefined);
          setFailure(undefined);
          setBusy(true);
          setSearch(event.target.value);
        }} />
      <RegistryFailure error={failure} copy={copy} errorText={errorText} onRetry={() => {
        setBusy(true);
        setFailure(undefined);
        setAttempt((previous) => previous + 1);
      }} />
      <FolderFailures rows={folderRows} errorText={errorText} />
      {busy ? <p role="status">{copy.loadingState}</p> : null}
      {renderListings(listings)}
      {next ? <button type="button" disabled={busy || cursor === next} onClick={() => {
        setBusy(true);
        setFailure(undefined);
        setCursor(next);
      }}>{copy.loadMoreAction}</button> : null}
    </div>
  );
}
