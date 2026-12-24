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
  /** What the failed action was on (listing id, URL or connection id); absent for a failed list read. */
  readonly failureTargetId?: string | undefined;
  readonly lastConnect: LastConnect | undefined;
  readonly error: Error | undefined;
  connect(request: { readonly listing: ConnectorListing } | { readonly url: string }): Promise<ConnectResult>;
  disconnect(id: string): Promise<void>;
  /** Present only when the installer port can turn a connection on or off. */
  setEnabled?(id: string, enabled: boolean): Promise<void>;
  /** Tests a connection again where the port can, and re-reads the list. */
  check?(id: string): Promise<void>;
  readonly checkingIds?: ReadonlySet<string>;
  refresh(): void;
  /** Retry the failed mutation, or reload if the list read failed. */
  retry?(): void;
  /** `refresh` for automatic triggers: never starts a second list read while one is running. */
  revalidate?(): void;
}

type InstallerAction = 'list' | 'connect' | 'disconnect' | 'toggle' | 'check';

const ACTION_FAILURES = {
  list: ['CONNECTOR_LIST_FAILED', 'Could not load installed connectors.'],
  connect: ['CONNECTOR_CONNECT_FAILED', 'Could not connect this connector.'],
  disconnect: ['CONNECTOR_DISCONNECT_FAILED', 'Could not disconnect this connector.'],
  toggle: ['CONNECTOR_TOGGLE_FAILED', 'Could not turn this connector on or off.'],
  check: ['CONNECTOR_CHECK_FAILED', 'Could not check this connector.'],
} as const;

function actionFailure(action: InstallerAction, cause: unknown): ConnectorError {
  // A typed failure carries its own text and code, written to be reported.
  if (cause instanceof ConnectorError) return cause;
  // Port messages can contain credentials or workspace data. Preserve their stable codes for the UI.
  const [code, message] = ACTION_FAILURES[action];
  return new ConnectorError({ code, message, cause });
}

function contextChanged(): ConnectorError {
  return new ConnectorError({ code: 'CONNECTOR_CONTEXT_CHANGED', message: 'The connector workspace changed during the operation.' });
}

interface InstallerState {
  readonly generation: InstallerGeneration;
  readonly installed: readonly InstalledConnector[];
  readonly pending: ReadonlyMap<string, symbol>;
  readonly checking: ReadonlySet<string>;
  readonly results: ReadonlyMap<string, ConnectResult>;
  readonly connectionIds: ReadonlyMap<string, string>;
  readonly error?: Error | undefined;
  readonly failure?: ConnectorError | undefined;
  readonly failureTargetId?: string | undefined;
  readonly retryAction?: (() => Promise<unknown>) | undefined;
  readonly lastConnect?: LastConnect | undefined;
  readonly urlConnect?: LastConnect | undefined;
}

function emptyInstaller(generation: InstallerGeneration): InstallerState {
  return { generation, installed: [], pending: new Map(), checking: new Set(), results: new Map(), connectionIds: new Map() };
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
    ...(clearFailure ? { error: undefined, failure: undefined, failureTargetId: undefined, retryAction: undefined } : {}),
    lastConnect: latest && results.has(latest.targetId) ? latest : undefined,
    urlConnect: reconcileUrlConnect(state.urlConnect, saved),
  };
}

function reconcileUrlConnect(
  pending: LastConnect | undefined,
  rows: ReadonlyMap<string, InstalledConnector>,
): LastConnect | undefined {
  // When the host reports the persisted sign-in is complete, retire the transient URL.
  if (!pending || pending.result.status === 'connected') return pending;
  const { serverId } = pending.result;
  const status = rows.get(serverId)?.status;
  if (status === 'connected') return { ...pending, result: { status, serverId } };
  if (pending.result.status === 'disabled' && status === 'needs_auth') return { ...pending, result: { status, serverId } };
  return pending;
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
  const generation = useMemo(() => ({ installer, actionRevision: 0, reading: 0, rereadWanted: false, urlAttempt: undefined as symbol | undefined }), [installer]);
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
    generation.reading += 1;
    const settled = () => {
      generation.reading -= 1;
      // A trigger that arrived mid-read may be newer than what was read.
      if (generation.reading === 0 && generation.rereadWanted) {
        generation.rereadWanted = false;
        setReloadToken((token) => token + 1);
      }
    };
    void Promise.resolve().then(() => installer.list()).then(
      (rows) => {
        // A newer refresh or workspace change supersedes this read.
        if (active && generation === activeGeneration.current) {
          update((previous) => reconcileInstalled(previous, rows, actionRevision === generation.actionRevision && previous.failureTargetId === undefined));
        }
      },
      (caught: unknown) => {
        if (active && generation === activeGeneration.current) {
          update((previous) => previous.failureTargetId === undefined
            ? { ...previous, error: asError({ caught }), failure: actionFailure('list', caught) }
            : previous);
        }
      },
    ).finally(settled);
    return () => { active = false; };
  }, [generation, installer, reloadToken, update]);

  const refresh = useCallback(() => setReloadToken((token) => token + 1), []);
  const revalidate = useCallback(() => {
    if (generation.reading > 0) generation.rereadWanted = true;
    else refresh();
  }, [generation, refresh]);
  const act = installerActions(generation, activeGeneration, update, refresh);

  return {
    installed: state.installed,
    pendingId: [...state.pending.keys()].at(-1) ?? null,
    pendingIds: new Set(state.pending.keys()),
    checkingIds: state.checking,
    lastConnect: state.lastConnect,
    urlConnect: state.urlConnect,
    connectResults: state.results,
    connectionIds: state.connectionIds,
    error: state.error,
    ...(state.failure === undefined ? {} : { failure: state.failure, failureTargetId: state.failureTargetId }),
    ...act,
    refresh,
    retry: () => {
      if (state.retryAction && state.failureTargetId !== undefined) void state.retryAction().catch(() => undefined);
      else refresh();
    },
    revalidate,
  };
}

interface InstallerGeneration {
  readonly installer: ConnectorInstaller;
  actionRevision: number;
  reading: number;
  rereadWanted: boolean;
  urlAttempt: symbol | undefined;
}

function installerActions(
  generation: InstallerGeneration,
  activeGeneration: { readonly current: InstallerGeneration | undefined },
  setState: (update: (state: InstallerState) => InstallerState) => void,
  refresh: () => void,
): Pick<UseConnectorInstallerResult, 'connect' | 'disconnect' | 'setEnabled' | 'check'> {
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
        ...state, error: asError({ caught }), failure: actionFailure(action, caught), failureTargetId: target,
        retryAction: () => run(action, target, perform, apply),
      })));
      throw caught;
    }
  }

  const toggle = installer.setEnabled === undefined ? {} : {
    setEnabled(id: string, enabled: boolean) {
      // The refresh that follows a success reads the stored state back.
      return run('toggle', id, async () => installer.setEnabled?.(id, enabled), (state) => ({
        ...state, error: undefined, failure: undefined, failureTargetId: undefined, retryAction: undefined,
      }));
    },
  };

  // Kept apart from `pending`: a test in flight reads as "checking", not as "connecting".
  async function check(id: string): Promise<void> {
    if (generation !== activeGeneration.current) throw contextChanged();
    generation.actionRevision += 1;
    setState((state) => ({ ...state, checking: new Set(state.checking).add(id) }));
    try {
      await installer.check?.(id);
      setState((state) => ({ ...state, error: undefined, failure: undefined, failureTargetId: undefined, retryAction: undefined }));
    } catch (caught) {
      setState((state) => ({
        ...state, error: asError({ caught }), failure: actionFailure('check', caught), failureTargetId: id, retryAction: () => check(id),
      }));
      throw caught;
    } finally {
      setState((state) => ({ ...state, checking: new Set([...state.checking].filter((item) => item !== id)) }));
      refresh();
    }
  }

  return {
    ...toggle,
    check,
    connect(request) {
      const targetId = 'listing' in request ? request.listing.id : request.url;
      const fromUrl = 'url' in request;
      const perform = () => installer.connect(request);
      if (!fromUrl) return run('connect', targetId, perform, (state, result) => storeConnectResult(state, { targetId, result }, false));

      const attempt = Symbol();
      return run('connect', targetId, () => {
        generation.urlAttempt = attempt;
        return perform();
      }, (state, result) => generation.urlAttempt === attempt
        ? storeConnectResult(state, { targetId, result }, true)
        : state);
    },
    disconnect(id) {
      return run('disconnect', id, () => installer.disconnect(id), (state) => ({
        ...withoutConnection(state, id), error: undefined, failure: undefined, failureTargetId: undefined, retryAction: undefined,
      }));
    },
  };
}

function storeConnectResult(state: InstallerState, latest: LastConnect, fromUrl: boolean): InstallerState {
  const settled = { ...state, error: undefined, failure: undefined, failureTargetId: undefined, retryAction: undefined };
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
