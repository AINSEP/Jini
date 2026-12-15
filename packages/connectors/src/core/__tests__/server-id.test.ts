import { describe, expect, it } from 'vitest';
import { connectorServerId } from '../server-id.js';

const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

describe('connectorServerId', () => {
  it('slugs a registry name', () => {
    expect(connectorServerId({ listingId: 'acme/docs' })).toBe('acme-docs');
  });

  it('slugs a URL-derived id', () => {
    expect(connectorServerId({ listingId: 'url:mcp.example/v1/sse' })).toBe('url-mcp-example-v1-sse');
  });

  it('collapses runs of separators and drops leading ones', () => {
    expect(connectorServerId({ listingId: '  --Acme__Docs!! ' })).toBe('acme-docs');
  });

  it('caps at 40 characters without a trailing hyphen', () => {
    const id = connectorServerId({ listingId: `${'a'.repeat(39)}-b` });
    expect(id).toBe('a'.repeat(39));
    expect(id.length).toBeLessThanOrEqual(40);
    expect(CONNECTION_ID.test(id)).toBe(true);
  });

  it('falls back when nothing usable remains', () => {
    expect(connectorServerId({ listingId: '///' })).toBe('connector');
  });
});
