import { describe, expect, it } from 'vitest';
import type { ConnectorListing } from '../../ports/index.js';
import { curatedConnectors, mergeCurated } from '../curated.js';

function listing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  return {
    id: 'com.acme/docs',
    name: 'com.acme/docs',
    publisher: 'com.acme',
    title: 'docs',
    description: '',
    version: '1.0.0',
    transport: 'remote',
    remoteUrl: 'https://mcp.example/sse',
    auth: 'none',
    requiredHeaders: [],
    verifiedPublisher: true,
    source: 'registry',
    ...overrides,
  };
}

describe('mergeCurated', () => {
  it('lets a curated entry win on an id clash and marks it curated', () => {
    const merged = mergeCurated({
      registry: [listing(), listing({ id: 'com.acme/other', name: 'com.acme/other' })],
      curated: [listing({ title: 'Curated docs', source: 'registry' })],
    });
    expect(merged.map((item) => item.id)).toEqual(['com.acme/docs', 'com.acme/other']);
    expect(merged[0]?.title).toBe('Curated docs');
    expect(merged[0]?.source).toBe('curated');
    expect(merged[1]?.source).toBe('registry');
  });

  it('appends curated entries the registry did not have, in supplied order', () => {
    const merged = mergeCurated({
      registry: [listing()],
      curated: [listing({ id: 'host/one', name: 'host/one' }), listing({ id: 'host/two', name: 'host/two' })],
    });
    expect(merged.map((item) => item.id)).toEqual(['com.acme/docs', 'host/one', 'host/two']);
    expect(merged.every((item, index) => index === 0 || item.source === 'curated')).toBe(true);
  });
});

it('loads the shipped verified connector definitions', () => {
  expect(curatedConnectors.map(({ title, remoteUrl, verifiedPublisher, source }) => [title, remoteUrl, verifiedPublisher, source])).toEqual([
    ['Notion', 'https://mcp.notion.com/mcp', true, 'curated'],
    ['Linear', 'https://mcp.linear.app/mcp', true, 'curated'],
    ['Composio', 'https://connect.composio.dev/mcp', true, 'curated'],
  ]);
});
