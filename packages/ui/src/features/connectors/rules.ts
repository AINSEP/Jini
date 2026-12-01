/** Connector reconciliation and logo rules shared by Memory. */
import type { Connector, ConnectorStatusMap } from './types.js';
import { omitKeys } from '../../utils/omit-keys.js';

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
    return { ...omitKeys(connector, ['accountLabel', 'lastError']), ...next };
  });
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
