import { describe, expect, it } from 'vitest';
import type { ConnectorListing } from '../../ports/index.js';
import { curatedFromConfig, mergeCurated } from '../curated.js';
import { sample } from './samples.js';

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

it('turns the sample server definitions into verified curated listings', () => {
  const listings = curatedFromConfig({ entries: [sample('notion'), sample('linear'), sample('composio')] });
  expect(listings.map(({ title, remoteUrl, auth, verifiedPublisher, source }) => [title, remoteUrl, auth, verifiedPublisher, source])).toEqual([
    ['Notion', 'https://mcp.notion.com/mcp', 'oauth', true, 'curated'],
    ['Linear', 'https://mcp.linear.app/mcp', 'oauth', true, 'curated'],
    ['Composio', 'https://connect.composio.dev/mcp', 'oauth', true, 'curated'],
  ]);
});

it('accepts an mcpServers block', () => {
  const listings = curatedFromConfig({ entries: [{ mcpServers: { docs: { url: 'https://mcp.example/mcp' } } }] });
  expect(listings).toMatchObject([{ title: 'docs', remoteUrl: 'https://mcp.example/mcp', source: 'curated' }]);
});

it('names the invalid entry in a typed error', () => {
  expect(() => curatedFromConfig({ entries: [sample('notion'), { name: 'com.acme/broken' }] })).toThrow(
    expect.objectContaining({ code: 'CONNECTOR_FILE_INVALID_SERVER', message: expect.stringContaining('entry 2 ("com.acme/broken")') }),
  );
});

it('keeps a stated auth mode and lets the host leave publishers unverified', () => {
  const listings = curatedFromConfig(
    { entries: [{ mcpServers: { open: { url: 'https://mcp.example/mcp', auth: 'none' } } }] },
    { verified: false },
  );
  expect(listings).toMatchObject([{ auth: 'none', verifiedPublisher: false, source: 'curated' }]);
});
