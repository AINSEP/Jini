import { expect, it } from 'vitest';
import type { Connector } from '../../connectors/types.js';
import type { MemoryExtractionRecord, MemorySuggestion } from '../types.js';
import * as rules from '../rules.js';

const connector: Connector = { id: 'mail', name: 'Mail', provider: 'Provider', category: 'Messages', status: 'connected', accountLabel: 'old', lastError: 'stale', tools: [{ name: 'read', safety: { sideEffect: 'none' } }], toolCount: 5, toolsNextCursor: 'next' };

it('emits only the requested memory config flag with its exact boolean', () => {
  expect(rules.enabledPatch({ enabled: true })).toEqual({ enabled: true });
  expect(rules.enabledPatch({ enabled: false })).toEqual({ enabled: false });
  for (const flag of ['chatExtractionEnabled', 'profileEnabled', 'rewriteEnabled', 'verifyEnabled'] as const) {
    expect(rules.singleFlagPatch({ flag, value: false })).toEqual({ [flag]: false });
    expect(rules.singleFlagPatch({ flag, value: true })).toEqual({ [flag]: true });
  }
});

it('shows non-connector extraction history only under the all filter', () => {
  const extractions: MemoryExtractionRecord[] = [
    { id: 'connector', kind: 'connector', phase: 'success', startedAt: 1 },
    { id: 'chat', kind: 'llm', phase: 'success', startedAt: 2 },
  ];
  expect(rules.visibleExtractionsFor({ extractions, filter: 'all' })).toEqual([{ id: 'chat', kind: 'llm', phase: 'success', startedAt: 2 }]);
  expect(rules.visibleExtractionsFor({ extractions, filter: 'profile' })).toEqual([]);
  expect(extractions.map(row => row.id)).toEqual(['connector', 'chat']);
});

it.each([['a', 'a'], ['a_09', 'a_09'], ['', undefined], ['UPPER', undefined], ['a-b', undefined], ['a/b', undefined], [' a', undefined], ['a!', undefined], ['a\n', undefined]])('maps suggestion id %s to %s', (id, expected) => {
  const suggestion: MemorySuggestion = { id: id!, name: 'Example', type: 'user', body: 'Content' };
  expect(rules.memoryEntryIdForConnectorSuggestion(suggestion)).toBe(expected);
});

it('upserts connector details, retaining loaded tools and cursors across sparse responses', () => {
  const current = [connector];
  expect(rules.upsertMemoryConnector({ current, next: null })).toBe(current);
  const next: Connector = { id: 'mail', name: 'Renamed', provider: 'Provider', category: 'Messages', status: 'available', tools: [] };
  expect(rules.upsertMemoryConnector({ current, next })).toEqual([{ ...connector, name: 'Renamed', status: 'available' }]);
  expect(rules.upsertMemoryConnector({ current, next: { ...next, id: 'new' } }).map(row => row.id)).toEqual(['mail', 'new']);
  expect(current).toEqual([connector]);
});

it('applies live auth status and clears stale account and error fields', () => {
  const { accountLabel: _account, lastError: _error, ...base } = connector;
  expect(rules.applyMemoryConnectorStatus({ connector, status: { status: 'available' } })).toEqual({ ...base, status: 'available' });
  expect(rules.applyMemoryConnectorStatus({ connector, status: { status: 'connected', accountLabel: 'new' } })).toEqual({ ...base, status: 'connected', accountLabel: 'new' });
  expect(connector.accountLabel).toBe('old');
});

it.each(['available', 'connected', 'error', 'disabled'] as const)('clears stale auth while preserving disabled state: %s', status => {
  const { accountLabel: _account, lastError: _error, ...base } = connector;
  expect(rules.connectorWithPendingAuthorization({ ...connector, status })).toEqual({ ...base, status: status === 'disabled' ? 'disabled' : 'available' });
  expect(connector.lastError).toBe('stale');
});
