import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../../core/errors.js';
import type { ConnectorCatalogPort, ConnectorListing } from '../../ports/index.js';
import { previewConnectorConnect, summarizeConnectorConnect } from '../approval.js';

function listing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  return {
    id: 'com.acme/docs',
    name: 'com.acme/docs',
    publisher: 'com.acme',
    title: 'Docs',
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

/** A local entry: the remote endpoint is absent, not present-and-undefined. */
function localListing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  const { remoteUrl: _remoteUrl, ...rest } = listing(overrides);
  return { ...rest, transport: 'local' };
}

const catalog: ConnectorCatalogPort = {
  list: async () => ({ listings: [], nextCursor: null, dropped: 0, stale: false }),
  find: async ({ id }) => (id === 'com.acme/docs' ? listing() : undefined),
};

describe('previewConnectorConnect', () => {
  it('shows publisher, trust and URL for a catalog listing', async () => {
    expect(await previewConnectorConnect({ catalog, input: { id: 'com.acme/docs' } })).toEqual({
      summary: 'Connect Docs by com.acme.',
      facts: [
        { label: 'Publisher', value: 'com.acme' },
        { label: 'Trust', value: 'Verified' },
        { label: 'URL', value: 'https://mcp.example/sse' },
      ],
    });
  });

  it('marks a pasted URL as community and uses the host as publisher', async () => {
    const preview = await previewConnectorConnect({ catalog, input: { url: 'https://mcp.example/sse' } });
    expect(preview.facts).toEqual([
      { label: 'Publisher', value: 'mcp.example' },
      { label: 'Trust', value: 'Community' },
      { label: 'URL', value: 'https://mcp.example/sse' },
    ]);
  });

  it('shows an empty URL fact for a local listing with no endpoint', async () => {
    const localCatalog: ConnectorCatalogPort = {
      ...catalog,
      find: async () => localListing(),
    };
    const preview = await previewConnectorConnect({ catalog: localCatalog, input: { id: 'com.acme/docs' } });
    expect(preview.facts).toEqual([
      { label: 'Publisher', value: 'com.acme' },
      { label: 'Trust', value: 'Verified' },
      { label: 'URL', value: '' },
    ]);
  });

  it('refuses an unknown id', async () => {
    const error = await previewConnectorConnect({ catalog, input: { id: 'nope' } }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe('CONNECTOR_NOT_FOUND');
    expect((error as ConnectorError).message).toContain('nope');
  });

  it('refuses a non-https URL', async () => {
    const error = await previewConnectorConnect({ catalog, input: { url: 'http://mcp.example' } }).catch((caught: unknown) => caught);
    expect((error as ConnectorError).code).toBe('CONNECTOR_INVALID_URL');
  });

  it('refuses when neither target is given', async () => {
    const error = await previewConnectorConnect({ catalog, input: {} }).catch((caught: unknown) => caught);
    expect((error as ConnectorError).code).toBe('CONNECTOR_NOT_FOUND');
    expect((error as ConnectorError).message).toContain('unknown');
  });
});

describe('summarizeConnectorConnect', () => {
  it('names the id, the url, or the selected connector', () => {
    expect(summarizeConnectorConnect({ input: { id: 'com.acme/docs' } })).toEqual({
      summary: 'Connect com.acme/docs.',
      facts: [{ label: 'Target', value: 'com.acme/docs' }],
    });
    expect(summarizeConnectorConnect({ input: { url: 'https://mcp.example' } }).facts).toEqual([
      { label: 'Target', value: 'https://mcp.example' },
    ]);
    expect(summarizeConnectorConnect({ input: 'not an object' })).toEqual({
      summary: 'Connect the selected connector.',
      facts: [{ label: 'Target', value: 'the selected connector' }],
    });
  });
});

it('keeps endpoint parameters out of both approval presentations', async () => {
  const input = { url: 'https://mcp.example/sse?token=fixture-secret#private-fragment' };
  const preview = await previewConnectorConnect({ catalog, input });
  const summary = summarizeConnectorConnect({ input });
  expect(preview.facts).toContainEqual({ label: 'URL', value: 'https://mcp.example/sse' });
  expect(summary.facts).toEqual([{ label: 'Target', value: 'https://mcp.example/sse' }]);
  expect(JSON.stringify({ preview, summary })).not.toMatch(/fixture-secret|private-fragment/);
});
