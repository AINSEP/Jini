import { describe, expect, it } from 'vitest';
import type { Connector } from '../types.js';
import * as rules from '../rules.js';

function connector({ ...overrides }: Partial<Connector>): Connector {
  return { id: 'mail', name: 'Mail', provider: 'Provider', category: 'Messages', status: 'available', tools: [], ...overrides };
}
const firstTool = { name: 'read', title: 'Read mail', safety: { sideEffect: 'none' } };
const secondTool = { name: 'send', safety: { sideEffect: 'write' } };

describe('connector display and discovery contracts', () => {
  it('clears only a present flag without mutating the original record', () => {
    const record = { mail: false, calendar: true };
    expect(rules.withoutKey({ record, key: 'absent' })).toBe(record);
    expect(rules.withoutKey({ record, key: 'mail' })).toEqual({ calendar: true });
    expect(record).toEqual({ mail: false, calendar: true });
  });

  it('distinguishes advertised counts from loaded pages, including zero', () => {
    expect(rules.getConnectorDisplayToolCount(connector({ tools: [firstTool] }))).toBe(1);
    expect(rules.getConnectorDisplayToolCount(connector({ tools: [firstTool], toolCount: 0 }))).toBe(0);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({}))).toBe(false);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({ tools: [firstTool] }))).toBe(true);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({ tools: [firstTool], toolCount: 2 }))).toBe(false);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({ tools: [firstTool], toolCount: 1 }))).toBe(true);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({ toolCount: 0 }))).toBe(true);
    expect(rules.hasLoadedAllAdvertisedConnectorTools(connector({ tools: [firstTool], toolCount: 1, toolsNextCursor: 'page2' }))).toBe(false);
  });

  it('appends unique preview tools in first-seen order and clears exhausted cursors', () => {
    const current = connector({ tools: [firstTool], toolCount: 3, featuredToolNames: ['read'], toolsNextCursor: 'old', toolsHasMore: true });
    const next = connector({ tools: [{ ...firstTool, title: 'duplicate' }, secondTool, secondTool] });
    expect(rules.mergeConnectorToolPreview({ current, next, append: true })).toEqual({
      ...connector({}), tools: [firstTool, secondTool], toolCount: 3, featuredToolNames: ['read'], toolsHasMore: false,
    });
    expect(current.toolsNextCursor).toBe('old');
    expect(current.tools).toEqual([firstTool]);
  });

  it('replaces previews and accepts explicit next-page metadata', () => {
    const current = connector({ tools: [firstTool], toolCount: 5, featuredToolNames: ['read'] });
    const next = connector({ tools: [secondTool], toolCount: 0, featuredToolNames: [], toolsNextCursor: 'next', toolsHasMore: true });
    expect(rules.mergeConnectorToolPreview({ current, next, append: false })).toEqual(next);
    expect(rules.mergeConnectorToolPreview({ current: connector({}), next: connector({}), append: false })).toEqual({ ...connector({}), toolsHasMore: false });
  });

  it('preserves action-result tools and metadata only when the response omits them', () => {
    const current = connector({ tools: [firstTool], toolCount: 7, featuredToolNames: ['read'] });
    expect(rules.mergeConnectorActionResult({ current, next: connector({ status: 'connected' }) })).toEqual({ ...current, status: 'connected' });
    const next = connector({ tools: [secondTool], toolCount: 0, featuredToolNames: [] });
    expect(rules.mergeConnectorActionResult({ current, next })).toEqual(next);
    expect(rules.mergeConnectorActionResult({ current: connector({}), next: connector({}) })).toEqual(connector({}));
  });

  it.each([
    ['name', ' MAIL ', 0], ['name', 'Mailbox', 1], ['name', 'My mail', 2],
    ['provider', 'mail', 0], ['category', 'mail', 3], ['accountLabel', 'mail', 3],
    ['description', 'mail', 8],
  ] as const)('ranks %s text %s at %s', (field, value, score) => {
    expect(rules.getConnectorSearchScore({ connector: connector({ name: 'Other', [field]: value }), query: ' MAIL ' })).toBe(score);
  });

  it('searches tool titles, names and descriptions and chooses the strongest match', () => {
    const tools = [{ name: 'mail-send', title: 'My mail', description: 'mail', safety: { sideEffect: 'write' } }];
    expect(rules.getConnectorSearchScore({ connector: connector({ name: 'Other', tools }), query: 'mail' })).toBe(6);
    expect(rules.getConnectorSearchScore({ connector: connector({ name: 'Other', tools }), query: 'my mail' })).toBe(5);
    expect(rules.getConnectorSearchScore({ connector: connector({ name: 'Other', tools }), query: 'send' })).toBe(7);
    expect(rules.getConnectorSearchScore({ connector: connector({ name: 'Other', tools: [{ ...tools[0]!, description: 'unique' }] }), query: 'unique' })).toBe(8);
    expect(rules.getConnectorSearchScore({ connector: connector({}), query: 'absent' })).toBeNull();
    expect(rules.getConnectorSearchScore({ connector: connector({}), query: '  ' })).toBe(0);
  });

  it('sorts display by connection, name and id without changing the input', () => {
    const connectors = [connector({ id: 'z', name: 'beta' }), connector({ id: 'b', name: 'alpha' }), connector({ id: 'a', name: 'Alpha' }), connector({ id: 'c', name: 'Zulu', status: 'connected' })];
    expect(rules.sortConnectorsForDisplay({ connectors }).map(c => c.id)).toEqual(['c', 'a', 'b', 'z']);
    expect(rules.sortConnectorsForSearch({ connectors, query: ' ' }).map(c => c.id)).toEqual(['c', 'a', 'b', 'z']);
    expect(connectors.map(c => c.id)).toEqual(['z', 'b', 'a', 'c']);
  });

  it('search orders relevance before connection, then names and ids, excluding misses', () => {
    const connectors = [connector({ id: 'miss', name: 'Other' }), connector({ id: 'z', name: 'My mail', status: 'connected' }), connector({ id: 'b', name: 'mail box' }), connector({ id: 'a', name: 'MAIL box' }), connector({ id: 'c', name: 'mail zebra', status: 'connected' }), connector({ id: 'exact', name: 'mail' })];
    expect(rules.sortConnectorsForSearch({ connectors, query: ' MAIL ' }).map(c => c.id)).toEqual(['exact', 'c', 'a', 'b', 'z']);
  });

  it.each([
    ['https://app.example', true], ['http://localhost:5555', true], ['https://127.0.0.1:8000', true], ['http://[::1]:8080', true],
    ['https://evil.example', false], ['https://localhost.evil.example', false], ['https://evil.localhost', false], ['ftp://localhost', false], ['not a URL', false],
  ] as const)('validates callback origin %s', (origin, allowed) => {
    expect(rules.isTrustedConnectorCallbackOrigin({ origin, currentOrigin: 'https://app.example' })).toBe(allowed);
  });

  it('shows both authorization alerts outside the detail panel and omits quiet connectors', () => {
    expect(rules.connectorPanelAlerts({ connectors: [connector({}), connector({ id: 'detail' }), connector({ id: 'quiet' })], detailConnectorId: 'detail', authorizationError: { mail: 'Denied', detail: 'Hidden' }, authorizationCancelFailed: { mail: true, detail: true }, cancelFailedMessage: 'Cancel failed' })).toEqual([
      { connectorId: 'mail', connectorName: 'Mail', message: 'Denied' },
      { connectorId: 'mail', connectorName: 'Mail', message: 'Cancel failed' },
    ]);
  });

  it('formats account, category, tool badges and every public status label', () => {
    expect(rules.getDisplayableConnectorAccountLabel(connector({ accountLabel: 'me@example.com' }))).toBe('me@example.com');
    expect(rules.getDisplayableConnectorAccountLabel(connector({}))).toBeUndefined();
    expect(rules.defaultCategoryLabel({ category: 'Custom category' })).toBe('Custom category');
    expect([0, 1, 12].map(count => rules.formatToolsBadge({ count }))).toEqual(['No tools', '1 tool', '12 tools']);
    expect([0, 1, 12].map(count => rules.toolsBadgeTranslation({ count }))).toEqual([{ key: 'No tools' }, { key: '1 tool' }, { key: '{count} tools', vars: { count: 12 } }]);
    expect((['available', 'connected', 'error', 'disabled'] as const).map(status => rules.statusLabel({ status }))).toEqual(['Available', 'Connected', 'Error', 'Disabled']);
  });
});
