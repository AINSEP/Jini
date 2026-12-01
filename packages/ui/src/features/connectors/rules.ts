/** Connector callback-origin validation and search/display sorting; no React, transport or DOM. */
import type {
  Connector,
  ConnectorAction,
  ConnectorActionFlags,
  ConnectorAuthorizationPending,
  ConnectorAuthorizationPendingState,
  ConnectorActionResult,
  ConnectorStatusMap,
  ConnectorPanelAlert,
  ConnectorStatus,
  ProviderTab,
} from './types.js';
import { omitKeys } from '@jini-ai/core/records';

/** Removes `key` from `record`, preserving referential identity when the key
 *  was already absent — the shared shape behind the connector hooks' several
 *  "clear this connector's flag if it has one" state updates. */
export function withoutKey<T>(
  { record, key }: { record: Record<string, T>; key: string },
  _optional: Record<string, never> = {},
): Record<string, T> {
  if (record[key] === undefined) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/** Restricts the catalog to a single provider tab's `match` predicate, defaulting to the first tab. */
export function scopeConnectorsToProvider(
  { connectors, providerTabs, selectedProviderId }: { connectors: Connector[]; providerTabs: readonly ProviderTab[]; selectedProviderId: string },
  _optional: Record<string, never> = {},
): Connector[] {
  const tab = providerTabs.find((p) => p.id === selectedProviderId) ?? providerTabs[0];
  if (!tab) return connectors;
  return connectors.filter((connector) => tab.match(connector));
}

export function mergeConnectors({ current, incoming }: { current: Connector[]; incoming: Connector[] }, _optional: Record<string, never> = {}): Connector[] {
  if (current.length === 0) return incoming;
  const incomingById = new Map(incoming.map((connector) => [connector.id, connector]));
  const merged = current.map((connector) => {
    const next = incomingById.get(connector.id);
    if (!next) return connector;
    const toolCount = next.toolCount ?? connector.toolCount;
    const toolsNextCursor = next.toolsNextCursor ?? connector.toolsNextCursor;
    const toolsHasMore = next.toolsHasMore ?? connector.toolsHasMore;
    return {
      ...connector,
      ...next,
      tools: next.tools.length > 0 ? next.tools : connector.tools,
      ...(toolCount !== undefined ? { toolCount } : {}),
      ...(toolsNextCursor !== undefined ? { toolsNextCursor } : {}),
      ...(toolsHasMore !== undefined ? { toolsHasMore } : {}),
    };
  });
  const currentIds = new Set(current.map((connector) => connector.id));
  for (const connector of incoming) {
    if (!currentIds.has(connector.id)) merged.push(connector);
  }
  return merged;
}

export function pruneConnectorAuthorizationPending(
  { pending, nowMs }: { pending: ConnectorAuthorizationPendingState; nowMs: number },
  _optional: Record<string, never> = {},
): ConnectorAuthorizationPendingState {
  const next: ConnectorAuthorizationPendingState = {};
  for (const [connectorId, state] of Object.entries(pending)) {
    const expiresAtMs = state.expiresAt ? Date.parse(state.expiresAt) : Number.NaN;
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) continue;
    next[connectorId] = {
      ...(state.expiresAt ? { expiresAt: state.expiresAt } : {}),
      ...(state.redirectUrl ? { redirectUrl: state.redirectUrl } : {}),
    };
  }
  return next;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function parsePendingEntry(state: unknown): ConnectorAuthorizationPending {
  if (!isPlainRecord(state)) return {};
  const { expiresAt, redirectUrl } = state;
  return {
    ...(isNonBlankString(expiresAt) ? { expiresAt } : {}),
    ...(isNonBlankString(redirectUrl) ? { redirectUrl } : {}),
  };
}

export function parseConnectorAuthorizationPendingState({ raw }: { raw: string }, _optional: Record<string, never> = {}): ConnectorAuthorizationPendingState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isPlainRecord(parsed)) return {};
  const pending: ConnectorAuthorizationPendingState = {};
  for (const [connectorId, state] of Object.entries(parsed)) {
    if (!connectorId) continue;
    pending[connectorId] = parsePendingEntry(state);
  }
  return pending;
}

/** Derives the connect/disconnect/authorization-pending flags a card or drawer renders its actions from. */
export function connectorActionFlags({
  connector,
  pendingAction,
  authorizationPending,
  disabled,
}: {
  connector: Connector;
  pendingAction: ConnectorAction | null;
  authorizationPending: ConnectorAuthorizationPending | undefined;
  disabled: boolean;
}): ConnectorActionFlags {
  const isConnected = connector.status === 'connected';
  const isAuthorizationPending = !isConnected && authorizationPending !== undefined;
  const isPending = pendingAction !== null || isAuthorizationPending;
  const canAct = !disabled && !isPending;
  return {
    isConnecting: pendingAction === 'connect',
    isDisconnecting: pendingAction === 'disconnect',
    isConnected,
    isAuthorizationPending,
    canConnect: canAct && connector.status === 'available',
    canDisconnect: canAct && isConnected,
    redirectUrl: isAuthorizationPending ? authorizationPending.redirectUrl : undefined,
  };
}

export function updateConnectorAuthorizationPendingFromConnectResponse(
  { pending, response, nowMs }: { pending: ConnectorAuthorizationPendingState; response: ConnectorActionResult; nowMs: number },
  _optional: Record<string, never> = {},
): ConnectorAuthorizationPendingState {
  if (!response.connector) return pending;
  const connectorId = response.connector.id;
  const next = { ...pending };
  if (response.auth?.kind === 'redirect_required' || response.auth?.kind === 'pending') {
    next[connectorId] = {
      ...(response.auth.expiresAt ? { expiresAt: response.auth.expiresAt } : {}),
      ...(response.auth.redirectUrl ? { redirectUrl: response.auth.redirectUrl } : {}),
    };
    return pruneConnectorAuthorizationPending({ pending: next, nowMs });
  }
  delete next[connectorId];
  return pruneConnectorAuthorizationPending({ pending: next, nowMs });
}

export function updateConnectorAuthorizationPendingFromStatuses(
  { pending, statuses, nowMs }: { pending: ConnectorAuthorizationPendingState; statuses: ConnectorStatusMap; nowMs: number },
  _optional: Record<string, never> = {},
): ConnectorAuthorizationPendingState {
  const next = { ...pending };
  for (const [connectorId, status] of Object.entries(statuses)) {
    if (status.status === 'connected') delete next[connectorId];
  }
  return pruneConnectorAuthorizationPending({ pending: next, nowMs });
}

/** Drops every entry whose connector is now `connected`. Returns `record` itself when nothing
 *  changed, so a React state update can bail out. @complexity O(s) in the status map; copying
 *  the record also takes O(r) in its number of entries. */
export function withoutConnectedEntries<T>(
  { record, statuses }: { record: Record<string, T>; statuses: ConnectorStatusMap },
  _optional: Record<string, never> = {},
): Record<string, T> {
  let mutated = false;
  const next = { ...record };
  for (const [connectorId, status] of Object.entries(statuses)) {
    if (status.status === 'connected' && next[connectorId] !== undefined) {
      delete next[connectorId];
      mutated = true;
    }
  }
  return mutated ? next : record;
}

export function clearConnectorAuthorizationErrorsForConnected(
  { errors, statuses }: { errors: Record<string, string>; statuses: ConnectorStatusMap },
  _optional: Record<string, never> = {},
): Record<string, string> {
  return withoutConnectedEntries({ record: errors, statuses });
}

export function clearConnectorAuthorizationCancelFailuresForConnected(
  { failures, statuses }: { failures: Record<string, boolean>; statuses: ConnectorStatusMap },
  _optional: Record<string, never> = {},
): Record<string, boolean> {
  return withoutConnectedEntries({ record: failures, statuses });
}

export function clearConnectorAuthorizationPending(
  { pending, connectorId }: { pending: ConnectorAuthorizationPendingState; connectorId: string },
  _optional: Record<string, never> = {},
): ConnectorAuthorizationPendingState {
  if (pending[connectorId] === undefined) return pending;
  const next = { ...pending };
  delete next[connectorId];
  return next;
}

export function findStaleAuthorizations(
  { pendingBeforeReload, statuses, nowMs }: { pendingBeforeReload: ConnectorAuthorizationPendingState; statuses: ConnectorStatusMap; nowMs: number },
  _optional: Record<string, never> = {},
): string[] {
  return Object.keys(pendingBeforeReload).filter((connectorId) => {
    if (statuses[connectorId]?.status === 'connected') return false;
    const expiresAt = pendingBeforeReload[connectorId]?.expiresAt;
    if (!expiresAt) return false;
    const expiresAtMs = Date.parse(expiresAt);
    return Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
  });
}

export function connectorAuthSnapshotChanged(
  { current, next }: { current: Pick<Connector, 'status' | 'accountLabel' | 'lastError'> | null | undefined; next: { status: string; accountLabel?: string; lastError?: string } | null | undefined },
  _optional: Record<string, never> = {},
): boolean {
  if (current == null && next == null) return false;
  if (current == null || next == null) return true;
  return (
    next.status !== current.status ||
    next.accountLabel !== current.accountLabel ||
    next.lastError !== current.lastError
  );
}

export function hasConnectorStatusChanges({ current, statuses }: { current: Connector[]; statuses: ConnectorStatusMap }, _optional: Record<string, never> = {}): boolean {
  return current.some((connector) => connectorAuthSnapshotChanged({ current: connector, next: statuses[connector.id] }));
}

export function applyConnectorStatuses({ current, statuses }: { current: Connector[]; statuses: ConnectorStatusMap }, _optional: Record<string, never> = {}): Connector[] {
  if (Object.keys(statuses).length === 0) return current;
  return current.map((connector) => {
    const next = statuses[connector.id];
    if (!next) return connector;
    return { ...omitKeys({ source: connector, keys: ['accountLabel', 'lastError'] }), ...next };
  });
}

export function getConnectorDisplayToolCount(connector: Connector): number {
  return connector.toolCount ?? connector.tools.length;
}

export function hasLoadedAllAdvertisedConnectorTools(connector: Connector): boolean {
  if (connector.toolsNextCursor) return false;
  if (connector.toolCount === undefined) return connector.tools.length > 0;
  return connector.tools.length >= connector.toolCount;
}

function mergeConnectorTools(
  current: Connector['tools'],
  incoming: Connector['tools'],
): Connector['tools'] {
  const seen = new Set<string>();
  const merged: Connector['tools'] = [];
  for (const tool of [...current, ...incoming]) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    merged.push(tool);
  }
  return merged;
}

export function mergeConnectorToolPreview({ current, next, append }: { current: Connector; next: Connector; append: boolean }, _optional: Record<string, never> = {}): Connector {
  const toolCount = next.toolCount ?? current.toolCount;
  const featuredToolNames = next.featuredToolNames ?? current.featuredToolNames;
  const merged: Connector = {
    ...current,
    ...next,
    tools: append ? mergeConnectorTools(current.tools, next.tools) : next.tools,
    toolsHasMore: next.toolsHasMore ?? false,
    ...(toolCount !== undefined ? { toolCount } : {}),
    ...(featuredToolNames !== undefined ? { featuredToolNames } : {}),
  };
  if (next.toolsNextCursor !== undefined) return { ...merged, toolsNextCursor: next.toolsNextCursor };
  return omitKeys({ source: merged, keys: ['toolsNextCursor'] });
}

export function mergeConnectorActionResult({ current, next }: { current: Connector; next: Connector }, _optional: Record<string, never> = {}): Connector {
  const toolCount = next.toolCount ?? current.toolCount;
  const featuredToolNames = next.featuredToolNames ?? current.featuredToolNames;
  return {
    ...current,
    ...next,
    tools: next.tools.length > 0 ? next.tools : current.tools,
    ...(toolCount !== undefined ? { toolCount } : {}),
    ...(featuredToolNames !== undefined ? { featuredToolNames } : {}),
  };
}

function normalizedSearchValue(value: string | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function scoreConnectorText(value: string | undefined, query: string, baseScore: number): number | null {
  const normalized = normalizedSearchValue(value);
  if (!normalized) return null;
  if (normalized === query) return baseScore;
  if (normalized.startsWith(query)) return baseScore + 1;
  if (normalized.includes(query)) return baseScore + 2;
  return null;
}

export function getConnectorSearchScore({ connector, query }: { connector: Connector; query: string }, _optional: Record<string, never> = {}): number | null {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return 0;

  const scores: number[] = [];
  const collect = (value: string | undefined, baseScore: number) => {
    const score = scoreConnectorText(value, normalizedQuery, baseScore);
    if (score !== null) scores.push(score);
  };

  collect(connector.name, 0);
  collect(connector.provider, 0);
  collect(connector.category, 3);
  collect(connector.accountLabel, 3);
  for (const tool of connector.tools) {
    collect(tool.title, 5);
    collect(tool.name, 5);
  }
  collect(connector.description, 8);
  for (const tool of connector.tools) {
    collect(tool.description, 8);
  }

  return scores.length ? Math.min(...scores) : null;
}

export function sortConnectorsForDisplay({ connectors }: { connectors: Connector[] }, _optional: Record<string, never> = {}): Connector[] {
  return [...connectors].sort((a, b) => {
    const aConnected = a.status === 'connected';
    const bConnected = b.status === 'connected';
    if (aConnected !== bConnected) return aConnected ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
  });
}

export function sortConnectorsForSearch({ connectors, query }: { connectors: Connector[]; query: string }, _optional: Record<string, never> = {}): Connector[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return sortConnectorsForDisplay({ connectors });

  return [...connectors]
    .map((connector) => ({ connector, score: getConnectorSearchScore({ connector, query: normalizedQuery }) }))
    .filter((entry): entry is { connector: Connector; score: number } => entry.score !== null)
    .sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const aConnected = a.connector.status === 'connected';
      const bConnected = b.connector.status === 'connected';
      if (aConnected !== bConnected) return aConnected ? -1 : 1;
      return (
        a.connector.name.localeCompare(b.connector.name, undefined, { sensitivity: 'base' }) ||
        a.connector.id.localeCompare(b.connector.id)
      );
    })
    .map((entry) => entry.connector);
}

/** Trusts same-origin + localhost-loopback so packaged dev URLs (different ports) keep working. */
export function isTrustedConnectorCallbackOrigin({ origin, currentOrigin }: { origin: string; currentOrigin: string }, _optional: Record<string, never> = {}): boolean {
  if (origin === currentOrigin) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return (
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '[::1]' ||
      url.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function connectorPanelAlerts(
  { connectors, detailConnectorId, authorizationError, authorizationCancelFailed, cancelFailedMessage }: { connectors: Connector[]; detailConnectorId: string | null; authorizationError: Record<string, string>; authorizationCancelFailed: Record<string, boolean>; cancelFailedMessage: string },
  _optional: Record<string, never> = {},
): ConnectorPanelAlert[] {
  const alerts: ConnectorPanelAlert[] = [];
  for (const connector of connectors) {
    if (connector.id === detailConnectorId) continue;
    const message = authorizationError[connector.id];
    if (message) {
      alerts.push({ connectorId: connector.id, connectorName: connector.name, message });
    }
    if (authorizationCancelFailed[connector.id]) {
      alerts.push({ connectorId: connector.id, connectorName: connector.name, message: cancelFailedMessage });
    }
  }
  return alerts;
}

/**
 * Default `getDisplayableAccountLabel` — shows any account label the host
 * supplies. The origin hid this for one specific provider (Connector Provider) with no
 * documented rationale; that's provider-specific policy, not generic logic,
 * so it's now a host-overridable default rather than baked in here. A host
 * that wants to hide the label for a specific provider passes its own
 * `getDisplayableAccountLabel` prop.
 */
export function getDisplayableConnectorAccountLabel(connector: Connector): string | undefined {
  return connector.accountLabel;
}

export function formatToolsBadge({ count }: { count: number }, _optional: Record<string, never> = {}): string {
  if (count === 0) return 'No tools';
  if (count === 1) return '1 tool';
  return `${count} tools`;
}

/** i18n-friendly variant of {@link formatToolsBadge}: a translation key plus
 *  interpolation vars, so a host dictionary can translate independent of the
 *  specific count rather than needing one entry per possible count value. */
export function toolsBadgeTranslation({ count }: { count: number }, _optional: Record<string, never> = {}): { key: string; vars?: Record<string, number> } {
  if (count === 0) return { key: 'No tools' };
  if (count === 1) return { key: '1 tool' };
  return { key: '{count} tools', vars: { count } };
}

const STATUS_LABELS: Record<ConnectorStatus, string> = {
  available: 'Available',
  connected: 'Connected',
  error: 'Error',
  disabled: 'Disabled',
};

export function statusLabel({ status }: { status: ConnectorStatus }, _optional: Record<string, never> = {}): string {
  return STATUS_LABELS[status];
}

export function defaultCategoryLabel({ category }: { category: string }, _optional: Record<string, never> = {}): string {
  return category;
}

/** Stable hash -> palette index, used for the fallback logo tile's hue. */
export function fallbackLogoPaletteIndex({ seed, paletteSize }: { seed: string; paletteSize: number }, _optional: Record<string, never> = {}): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % paletteSize;
}

export function fallbackLogoInitials({ name }: { name: string }, _optional: Record<string, never> = {}): string {
  const cleaned = name.trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/u);
  if (parts.length === 1) {
    const single = parts[0]!;
    // `single` is `parts[0]` when `parts.length === 1` — i.e. the whole
    // already-`.trim()`-ed `cleaned` string as one word, which the earlier
    // `!cleaned` check already proved non-empty. `single[0]` is therefore
    // always a defined character; only `single[1]` (absent for a
    // single-character name) is a real optional case. The `single[0] ?? ''`
    // fallback this used to have was dead code for every real input,
    // removed rather than tested around (same pattern as this file's other
    // `?? ''`/`?.[0] ?? ''` precedents just below).
    return single[0]!.toUpperCase() + (single[1] ?? '').toLowerCase();
  }
  // `cleaned` was already `.trim()`-ed above, so splitting on `\s+` can
  // never produce a leading empty segment — combined with the
  // `parts.length === 1` early return above, `parts[0]` and `parts[1]` are
  // both guaranteed non-empty strings here. The `?.[0] ?? ''` defensive
  // fallbacks this used to have were dead code for every real input,
  // removed rather than tested around (same pattern as this package's
  // `utils/auto-open-file.ts` `basenameOf` precedent).
  const first = parts[0]![0]!;
  const second = parts[1]![0]!;
  return (first + second).toUpperCase();
}
