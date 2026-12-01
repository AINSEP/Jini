import { describe, expect, it } from 'vitest';
import type { Connector, ConnectorStatusMap } from '../types.js';
import { applyConnectorStatuses, connectorAuthSnapshotChanged, fallbackLogoInitials, fallbackLogoPaletteIndex, hasConnectorStatusChanges, mergeConnectors, withoutConnectedEntries } from '../rules.js';

function makeConnector(overrides: Partial<Connector> = {}): Connector {
  return {
    id: 'slack',
    name: 'Slack',
    provider: 'Connector Provider',
    category: 'communication',
    status: 'available',
    tools: [],
    ...overrides,
  };
}

describe('mergeConnectors', () => {
  it('returns incoming when current is empty', () => {
    const incoming = [makeConnector()];
    expect(mergeConnectors({ current: [], incoming })).toBe(incoming);
  });

  it('preserves existing tools when incoming has none, but takes incoming otherwise', () => {
    const current = [makeConnector({ tools: [{ name: 't1', safety: { sideEffect: 'no_side_effect' } }] })];
    const incoming = [makeConnector({ status: 'connected', tools: [] })];
    const merged = mergeConnectors({ current, incoming });
    expect(merged[0]!.status).toBe('connected');
    expect(merged[0]!.tools).toHaveLength(1);
  });

  it('adds new connectors not present in current', () => {
    const current = [makeConnector({ id: 'a' })];
    const incoming = [makeConnector({ id: 'a' }), makeConnector({ id: 'b' })];
    const merged = mergeConnectors({ current, incoming });
    expect(merged.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('carries forward toolCount/toolsNextCursor/toolsHasMore when incoming omits them', () => {
    const current = [makeConnector({ toolCount: 5, toolsNextCursor: 'cursor-1', toolsHasMore: true })];
    const incoming = [makeConnector({})];
    const merged = mergeConnectors({ current, incoming });
    expect(merged[0]!.toolCount).toBe(5);
    expect(merged[0]!.toolsNextCursor).toBe('cursor-1');
    expect(merged[0]!.toolsHasMore).toBe(true);
  });
});

describe('connectorAuthSnapshotChanged / hasConnectorStatusChanges', () => {
  it('detects a status change', () => {
    expect(connectorAuthSnapshotChanged({ current: { status: 'available' }, next: { status: 'connected' } })).toBe(true);
  });

  it('detects no change', () => {
    expect(connectorAuthSnapshotChanged({ current: { status: 'available' }, next: { status: 'available' } })).toBe(false);
  });

  it('reports no change when both sides are null/undefined', () => {
    expect(connectorAuthSnapshotChanged({ current: null, next: undefined })).toBe(false);
    expect(connectorAuthSnapshotChanged({ current: undefined, next: null })).toBe(false);
  });

  it('reports a change when exactly one side is null/undefined', () => {
    expect(connectorAuthSnapshotChanged({ current: null, next: { status: 'connected' } })).toBe(true);
    expect(connectorAuthSnapshotChanged({ current: { status: 'connected' }, next: null })).toBe(true);
  });

  it('hasConnectorStatusChanges is true when any connector changed', () => {
    const current = [makeConnector({ status: 'available' })];
    const statuses: ConnectorStatusMap = { slack: { status: 'connected' } };
    expect(hasConnectorStatusChanges({ current, statuses })).toBe(true);
  });

  it('hasConnectorStatusChanges is false when nothing changed', () => {
    const current = [makeConnector({ status: 'connected' })];
    const statuses: ConnectorStatusMap = { slack: { status: 'connected' } };
    expect(hasConnectorStatusChanges({ current, statuses })).toBe(false);
  });
});

describe('applyConnectorStatuses', () => {
  it('applies a status update to the matching connector', () => {
    const current = [makeConnector({ status: 'available' })];
    const next = applyConnectorStatuses({ current, statuses: { slack: { status: 'connected', accountLabel: 'me@x.com' } } });
    expect(next[0]!.status).toBe('connected');
    expect(next[0]!.accountLabel).toBe('me@x.com');
  });

  it('returns the same reference when there are no statuses', () => {
    const current = [makeConnector()];
    expect(applyConnectorStatuses({ current, statuses: {} })).toBe(current);
  });

  it('clears accountLabel/lastError when the new status omits them', () => {
    const current = [makeConnector({ accountLabel: 'stale', lastError: 'stale error' })];
    const next = applyConnectorStatuses({ current, statuses: { slack: { status: 'available' } } });
    expect(next[0]!.accountLabel).toBeUndefined();
    expect(next[0]!.lastError).toBeUndefined();
  });
});

describe('fallback logo helpers', () => {
  it('builds initials from a single-word name', () => {
    expect(fallbackLogoInitials({ name: 'Slack' })).toBe('Sl');
  });

  it('builds initials from a multi-word name', () => {
    expect(fallbackLogoInitials({ name: 'Google Drive' })).toBe('GD');
  });

  it('falls back to ? for an empty name', () => {
    expect(fallbackLogoInitials({ name: '   ' })).toBe('?');
  });

  it('handles a single-character name (no second letter to lowercase)', () => {
    expect(fallbackLogoInitials({ name: 'X' })).toBe('X');
  });

  it('handles a two-character single-word name', () => {
    expect(fallbackLogoInitials({ name: 'Hi' })).toBe('Hi');
  });

  it('is stable for the same seed', () => {
    expect(fallbackLogoPaletteIndex({ seed: 'slack', paletteSize: 6 })).toBe(fallbackLogoPaletteIndex({ seed: 'slack', paletteSize: 6 }));
  });

  it('stays within the palette range', () => {
    const index = fallbackLogoPaletteIndex({ seed: 'anything-goes-here', paletteSize: 6 });
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(6);
  });
});

describe('rules branch boundaries', () => {
  it('mergeConnectors falls back to current tool metadata when incoming omits it', () => {
    const current = [makeConnector({ toolCount: 4, toolsNextCursor: 'c1', toolsHasMore: true })];
    const merged = mergeConnectors({ current, incoming: [makeConnector()] });
    expect(merged[0]).toMatchObject({ toolCount: 4, toolsNextCursor: 'c1', toolsHasMore: true });
  });

  it('mergeConnectors omits tool metadata keys when neither side has them', () => {
    const merged = mergeConnectors({ current: [makeConnector()], incoming: [makeConnector()] });
    expect(Object.keys(merged[0]!)).not.toEqual(expect.arrayContaining(['toolCount']));
    expect('toolsNextCursor' in merged[0]!).toBe(false);
    expect('toolsHasMore' in merged[0]!).toBe(false);
  });

  it('applyConnectorStatuses leaves a connector without a status entry untouched', () => {
    const untouched = makeConnector({ id: 'github', name: 'GitHub', accountLabel: 'me' });
    const result = applyConnectorStatuses({ current: [untouched], statuses: { slack: { status: 'connected' } } });
    expect(result[0]).toBe(untouched);
  });

  it('mergeConnectors keeps a current connector that incoming does not mention', () => {
    const kept = makeConnector({ id: 'github', name: 'GitHub' });
    const merged = mergeConnectors({ current: [kept, makeConnector()], incoming: [makeConnector({ status: 'connected' })] });
    expect(merged[0]).toBe(kept);
  });

  it('mergeConnectors takes incoming tools when incoming has some', () => {
    const current = [makeConnector({ tools: [{ name: 'old', safety: { sideEffect: 'no_side_effect' } }] })];
    const incoming = [makeConnector({ tools: [{ name: 'new', safety: { sideEffect: 'no_side_effect' } }] })];
    expect(mergeConnectors({ current, incoming })[0]!.tools.map((t) => t.name)).toEqual(['new']);
  });
});

describe('withoutConnectedEntries', () => {
  const statuses: ConnectorStatusMap = { slack: { status: 'connected' } };

  it('clears errors for now-connected connectors, returning the same reference if nothing changed', () => {
    const errors = { slack: 'oops' };
    expect(withoutConnectedEntries({ record: errors, statuses })).toEqual({});
    const untouched = { notion: 'oops' };
    expect(withoutConnectedEntries({ record: untouched, statuses })).toBe(untouched);
  });

  it('clears cancel-failed flags for now-connected connectors', () => {
    const failed = { slack: true };
    expect(withoutConnectedEntries({ record: failed, statuses })).toEqual({});
  });
});

it('withoutConnectedEntries returns the same object when nothing was cleared', () => {
  const failed = { slack: true };
  const statuses: ConnectorStatusMap = { slack: { status: 'available' }, other: { status: 'connected' } };
  expect(withoutConnectedEntries({ record: failed, statuses })).toBe(failed);
});
