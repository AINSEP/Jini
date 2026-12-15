import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../../core/errors.js';
import { listingFromUrl } from '../url.js';

describe('listingFromUrl', () => {
  it('returns a url-sourced listing', () => {
    const listing = listingFromUrl({ url: 'https://mcp.example/sse' });
    expect(listing.source).toBe('url');
    expect(listing.remoteUrl).toBe('https://mcp.example/sse');
    expect(listing.verifiedPublisher).toBe(false);
  });

  it('refuses a non-https URL with the connector error', () => {
    expect(() => listingFromUrl({ url: 'ftp://mcp.example/sse' })).toThrowError(ConnectorError);
  });
});
