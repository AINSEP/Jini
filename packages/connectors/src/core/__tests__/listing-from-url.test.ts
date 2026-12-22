import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../errors.js';
import { connectorListingFromUrl } from '../listing-from-url.js';

describe('connectorListingFromUrl', () => {
  it('builds an unverified remote listing from an https URL', () => {
    const listing = connectorListingFromUrl({ url: 'https://mcp.example/v1/sse' });
    expect(listing).toEqual({
      id: 'url:mcp.example/v1/sse',
      name: 'mcp.example/v1/sse',
      publisher: 'mcp.example',
      title: 'mcp.example',
      description: '',
      version: '0.0.0',
      transport: 'remote',
      remoteUrl: 'https://mcp.example/v1/sse',
      auth: 'unknown',
      requiredHeaders: [],
      verifiedPublisher: false,
      source: 'url',
    });
  });

  it('keeps the same id for the same endpoint with a trailing slash', () => {
    expect(connectorListingFromUrl({ url: 'https://mcp.example/v1/sse/' }).id).toBe('url:mcp.example/v1/sse');
  });

  it('refuses a non-https URL with the typed error', () => {
    expect(() => connectorListingFromUrl({ url: 'http://mcp.example/v1/sse' })).toThrowError(ConnectorError);
  });
});
