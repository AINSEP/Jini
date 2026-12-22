/**
 * @file The connector hooks: one reads the catalog, one drives installation.
 *
 * Each takes its port as a prop and falls back to `ConnectorUiProvider`'s
 * context. Both keep the request's own identity (`listing.id` or the URL) in
 * their pending state so a card can tell which row is busy.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConnectorError } from '../core/errors.js';
import type {
  ConnectResult,
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  InstalledConnector,
} from '../ports/index.js';
import { useOptionalConnectorUiPorts } from './context.js';

export interface UseConnectorCatalogProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly initialQuery?: string | undefined;
}

export interface UseConnectorCatalogResult {
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly includeCommunity: boolean;
  readonly setIncludeCommunity: (include: boolean) => void;
  readonly listings: readonly ConnectorListing[];
  readonly stale: boolean;
  readonly dropped: number;
  readonly status: 'loading' | 'ready' | 'error';
  readonly error: Error | undefined;
  readonly reload: () => void;
}

function asError({ caught }: { caught: unknown }): Error {
  return caught instanceof Error ? caught : new Error(String(caught));
}

/**
 * Reads one catalog page, reloading when the query or trust filter changes.
 *
 * @throws {Error} When no catalog port is supplied and no provider is mounted.
 * @complexity O(page size) per reload.
 */
export function useConnectorCatalog(props: UseConnectorCatalogProps = {}): UseConnectorCatalogResult {
  const context = useOptionalConnectorUiPorts();
  const catalog = props.catalog ?? context?.catalog;
  if (catalog === undefined) {
    throw new Error('useConnectorCatalog: pass a catalog port or render inside ConnectorUiProvider.');
  }
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [includeCommunity, setIncludeCommunity] = useState(false);
  const [listings, setListings] = useState<readonly ConnectorListing[]>([]);
  const [stale, setStale] = useState(false);
  const [dropped, setDropped] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    catalog.list({ query, includeCommunity }).then(
      (result) => {
        if (!active) return;
        setListings(result.listings);
        setStale(result.stale);
        setDropped(result.dropped);
        setStatus('ready');
        setError(undefined);
      },
      (caught: unknown) => {
        if (!active) return;
        setStatus('error');
        setError(asError({ caught }));
      },
    );
    return () => {
      active = false;
    };
  }, [catalog, query, includeCommunity, reloadToken]);

  return {
    query,
    setQuery,
    includeCommunity,
    setIncludeCommunity,
    listings,
    stale,
    dropped,
    status,
    error,
    reload: useCallback(() => setReloadToken((token) => token + 1), []),
  };
}

export interface UseConnectorInstallerProps {
  readonly installer?: ConnectorInstaller | undefined;
}

export interface LastConnect {
  /** The listing id or URL the result belongs to. */
  readonly targetId: string;
  readonly result: ConnectResult;
}

export interface UseConnectorInstallerResult {
  readonly installed: readonly InstalledConnector[];
  readonly pendingId: string | null;
  readonly pendingIds?: ReadonlySet<string>;
  readonly urlConnect?: LastConnect | undefined;
  readonly connectResults?: ReadonlyMap<string, ConnectResult>;
  readonly connectionIds?: ReadonlyMap<string, string>;
  readonly failure?: ConnectorError;
  readonly lastConnect: LastConnect | undefined;
  readonly error: Error | undefined;
  connect(request: { readonly listing: ConnectorListing } | { readonly url: string }): Promise<ConnectResult>;
  disconnect(id: string): Promise<void>;
  /** Present only when the installer port can turn a connection on or off. */
  setEnabled?(id: string, enabled: boolean): Promise<void>;
  refresh(): void;
}

type InstallerAction = 'list' | 'connect' | 'disconnect' | 'toggle';

const ACTION_FAILURES = {
  list: ['CONNECTOR_LIST_FAILED', 'Could not load installed connectors.'],
  connect: ['CONNECTOR_CONNECT_FAILED', 'Could not connect this connector.'],
  disconnect: ['CONNECTOR_DISCONNECT_FAILED', 'Could not disconnect this connector.'],
  toggle: ['CONNECTOR_TOGGLE_FAILED', 'Could not turn this connector on or off.'],
} as const;

const CONNECTION_MESSAGES: Partial<Record<ConnectorError['code'], string>> = {
  CONNECTOR_ID_CONFLICT: 'The connector conflicts with an existing connection.',
  CONNECTOR_LOCAL_NOT_ALLOWED: 'Local connector installation is disabled.',
  CONNECTOR_NOT_FOUND: 'The connector could not be found.',
  CONNECTOR_CONTEXT_CHANGED: 'The connector workspace changed during the operation.',
  OAUTH_PROVIDER_UNREACHABLE: 'The sign-in service could not be reached.',
  OAUTH_PROVIDER_REJECTED: 'The sign-in service rejected the request.',
  OAUTH_INVALID_STATE: 'The sign-in could not be verified. Start it again.',
  OAUTH_INVALID_GRANT: 'The sign-in is no longer valid. Start it again.',
  OAUTH_AUTHORIZATION_PENDING: 'The sign-in has not been approved yet.',
  OAUTH_SLOW_DOWN: 'The sign-in service asked to wait before trying again.',
  OAUTH_ACCESS_DENIED: 'The sign-in was declined.',
  OAUTH_EXPIRED_TOKEN: 'The sign-in code expired. Start it again.',
  OAUTH_UNSUPPORTED_GRANT: 'The sign-in service does not support this sign-in method.',
  OAUTH_MALFORMED_RESPONSE: 'The sign-in service sent a reply that could not be read.',
  OAUTH_RESOURCE_MISMATCH: 'The sign-in service does not match this connector address.',
  OAUTH_UNSAFE_ENDPOINT: 'The sign-in service uses an address that is not safe.',
  OAUTH_INVALID_REQUEST: 'The sign-in service refused the request as invalid.',
  OAUTH_AUTHORIZATION_CANCELLED: 'The sign-in was cancelled.',
  OAUTH_AUTHORIZATION_EXPIRED: 'The sign-in took too long. Start it again.',
};

function actionFailure(action: InstallerAction, cause: unknown): ConnectorError {
  const [fallbackCode, message] = ACTION_FAILURES[action];
  // Port messages can contain credentials or workspace data. Preserve their stable codes for the UI.
  const code = cause instanceof ConnectorError ? cause.code : fallbackCode;
  // A refused address carries the host's own wording, written to be shown.
  if (cause instanceof ConnectorError && code === 'CONNECTOR_URL_REFUSED') return cause;
  return new ConnectorError({ code, message: CONNECTION_MESSAGES[code] ?? message, cause });
}

function contextChanged(): ConnectorError {
  return new ConnectorError({ code: 'CONNECTOR_CONTEXT_CHANGED', message: 'The connector workspace changed during the operation.' });
}

interface InstallerState {
  readonly generation: InstallerGeneration;
  readonly installed: readonly InstalledConnector[];
  readonly pending: ReadonlyMap<string, symbol>;
  readonly results: ReadonlyMap<string, ConnectResult>;
  readonly connectionIds: ReadonlyMap<string, string>;
  readonly error?: Error | undefined;
  readonly failure?: ConnectorError | undefined;
  readonly lastConnect?: LastConnect | undefined;
  readonly urlConnect?: LastConnect | undefined;
}

function emptyInstaller(generation: InstallerGeneration): InstallerState {
  return { generation, installed: [], pending: new Map(), results: new Map(), connectionIds: new Map() };
}

function reconcileInstalled(state: InstallerState, rows: InstalledConnector[], clearFailure: boolean): InstallerState {
  const saved = new Map(rows.map((row) => [row.id, row]));
  const results = new Map(state.results);
  for (const [target, result] of results) {
    const row = saved.get(result.serverId);
    // Only a persisted connected row supersedes an optimistic result or its sign-in link.
    if (row?.status === 'connected') results.delete(target);
  }
  const latest = state.lastConnect;
  return {
    ...state, installed: rows, results,
    ...(clearFailure ? { error: undefined, failure: undefined } : {}),
    lastConnect: latest && results.has(latest.targetId) ? latest : undefined,
    urlConnect: reconcileUrlConnect(state.urlConnect, saved),
  };
}

function reconcileUrlConnect(
  pending: LastConnect | undefined,
  rows: ReadonlyMap<string, InstalledConnector>,
): LastConnect | undefined {
  // When the host reports the persisted sign-in is complete, retire the transient URL.
  if (pending?.result.status !== 'needs_auth' || rows.get(pending.result.serverId)?.status !== 'connected') return pending;
  return { ...pending, result: { status: 'connected', serverId: pending.result.serverId } };
}

function withoutConnection(state: InstallerState, id: string): InstallerState {
  return {
    ...state,
    installed: state.installed.filter((row) => row.id !== id),
    results: new Map([...state.results].filter(([, result]) => result.serverId !== id)),
    connectionIds: new Map([...state.connectionIds].filter(([, serverId]) => serverId !== id)),
    lastConnect: state.lastConnect?.result.serverId === id ? undefined : state.lastConnect,
    urlConnect: state.urlConnect?.result.serverId === id ? undefined : state.urlConnect,
  };
}

/**
 * Lists installed connectors and runs connect/disconnect through the installer
 * port, refreshing the list after every successful change.
 *
 * @throws {Error} When no installer port is supplied and no provider is mounted.
 * @complexity O(installed) per refresh.
 */
export function useConnectorInstaller(props: UseConnectorInstallerProps = {}): UseConnectorInstallerResult {
  const context = useOptionalConnectorUiPorts();
  const installer = props.installer ?? context?.installer;
  if (installer === undefined) {
    throw new Error('useConnectorInstaller: pass an installer port or render inside ConnectorUiProvider.');
  }
  return useWorkspaceInstaller(installer);
}

function useWorkspaceInstaller(installer: ConnectorInstaller): UseConnectorInstallerResult {
  const generation = useMemo(() => ({ installer, actionRevision: 0 }), [installer]);
  const [state, setState] = useState(() => emptyInstaller(generation));
  const [reloadToken, setReloadToken] = useState(0);
  const activeGeneration = useRef<typeof generation | undefined>(undefined);
  // Reset before children can render with the replacement workspace's ports.
  if (state.generation !== generation) setState(emptyInstaller(generation));
  const update = useCallback((apply: (previous: InstallerState) => InstallerState) => {
    // A queued update can be applied after React has committed a new workspace.
    setState((previous) => previous.generation === generation ? apply(previous) : previous);
  }, [generation]);

  useLayoutEffect(() => {
    activeGeneration.current = generation;
    return () => { activeGeneration.current = undefined; };
  }, [generation]);

  useEffect(() => {
    let active = true;
    const actionRevision = generation.actionRevision;
    void Promise.resolve().then(() => installer.list()).then(
      (rows) => {
        // A newer refresh or workspace change supersedes this read.
        if (active && generation === activeGeneration.current) {
          update((previous) => reconcileInstalled(previous, rows, actionRevision === generation.actionRevision));
        }
      },
      (caught: unknown) => {
        if (active && generation === activeGeneration.current) {
          update((previous) => ({ ...previous, error: asError({ caught }), failure: actionFailure('list', caught) }));
        }
      },
    );
    return () => { active = false; };
  }, [generation, installer, reloadToken, update]);

  const refresh = useCallback(() => setReloadToken((token) => token + 1), []);
  const act = installerActions(generation, activeGeneration, update, refresh);

  return {
    installed: state.installed,
    pendingId: [...state.pending.keys()].at(-1) ?? null,
    pendingIds: new Set(state.pending.keys()),
    lastConnect: state.lastConnect,
    urlConnect: state.urlConnect,
    connectResults: state.results,
    connectionIds: state.connectionIds,
    error: state.error,
    ...(state.failure === undefined ? {} : { failure: state.failure }),
    ...act,
    refresh,
  };
}

interface InstallerGeneration {
  readonly installer: ConnectorInstaller;
  actionRevision: number;
}

function installerActions(
  generation: InstallerGeneration,
  activeGeneration: { readonly current: InstallerGeneration | undefined },
  setState: (update: (state: InstallerState) => InstallerState) => void,
  refresh: () => void,
): Pick<UseConnectorInstallerResult, 'connect' | 'disconnect' | 'setEnabled'> {
  const { installer } = generation;

  async function run<T>(
    action: 'connect' | 'disconnect' | 'toggle',
    target: string,
    perform: () => Promise<T>,
    apply: (state: InstallerState, result: T) => InstallerState,
  ): Promise<T> {
    const isCurrent = () => generation === activeGeneration.current;
    // A handler retained from another workspace cannot dispatch against its old port.
    if (!isCurrent()) throw contextChanged();
    generation.actionRevision += 1;
    const token = Symbol();
    setState((state) => ({ ...state, pending: new Map(state.pending).set(target, token) }));
    try {
      const result = await perform();
      if (!isCurrent()) throw contextChanged();
      setState((state) => updateAction(state, target, token, () => apply(state, result)));
      refresh();
      return result;
    } catch (caught) {
      if (!isCurrent()) throw contextChanged();
      setState((state) => updateAction(state, target, token, () => ({
        ...state, error: asError({ caught }), failure: actionFailure(action, caught),
      })));
      throw caught;
    }
  }

  const toggle = installer.setEnabled === undefined ? {} : {
    setEnabled(id: string, enabled: boolean) {
      // The refresh that follows a success reads the stored state back.
      return run('toggle', id, async () => installer.setEnabled?.(id, enabled), (state) => ({
        ...state, error: undefined, failure: undefined,
      }));
    },
  };

  return {
    ...toggle,
    connect(request) {
      const targetId = 'listing' in request ? request.listing.id : request.url;
      return run('connect', targetId, () => installer.connect(request), (state, result) =>
        storeConnectResult(state, { targetId, result }, 'url' in request));
    },
    disconnect(id) {
      return run('disconnect', id, () => installer.disconnect(id), (state) => ({
        ...withoutConnection(state, id), error: undefined, failure: undefined,
      }));
    },
  };
}

function storeConnectResult(state: InstallerState, latest: LastConnect, fromUrl: boolean): InstallerState {
  const settled = { ...state, error: undefined, failure: undefined };
  // URL imports have their own result surface and cannot grant catalog card ownership.
  if (fromUrl) return { ...settled, urlConnect: latest };
  return {
    ...settled,
    results: new Map(state.results).set(latest.targetId, latest.result),
    connectionIds: new Map(state.connectionIds).set(latest.targetId, latest.result.serverId),
    lastConnect: latest,
  };
}

function updateAction(state: InstallerState, target: string, token: symbol, update: () => InstallerState): InstallerState {
  // An older attempt for the same target cannot settle its replacement's UI.
  if (state.pending.get(target) !== token) return state;
  const pending = new Map(state.pending);
  pending.delete(target);
  return { ...update(), pending };
}
