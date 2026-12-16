import { describe, expect, it } from 'vitest';
import { connectorServerId } from '../server-id.js';

const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

describe('connectorServerId', () => {
  it('slugs a registry name', () => {
    expect(connectorServerId({ listingId: 'acme/docs' })).toBe('acme-docs-65e1325a59c79c87');
  });

  it('slugs a URL-derived id', () => {
    expect(connectorServerId({ listingId: 'url:mcp.example/v1/sse' })).toBe('url-mcp-example-v1-sse-ecb3338b3cbd12c6');
  });

  it('collapses runs of separators and drops leading ones', () => {
    expect(connectorServerId({ listingId: '  --Acme__Docs!! ' })).toBe('acme-docs-772b035a1ab467de');
  });

  it('caps at 40 characters without a trailing hyphen', () => {
    const id = connectorServerId({ listingId: `${'a'.repeat(39)}-b` });
    expect(id).toBe(`${'a'.repeat(23)}-79a137a8dbf10751`);
    expect(id.length).toBeLessThanOrEqual(40);
    expect(CONNECTION_ID.test(id)).toBe(true);
  });

  it.each([
    ['com.acme/docs', 'com-acme/docs'],
    ['a'.repeat(50) + 'x', 'a'.repeat(50) + 'y'],
    ['///', '!!!'],
  ])('distinguishes %s from %s despite the shared slug', (left, right) => {
    expect(connectorServerId({ listingId: left })).not.toBe(connectorServerId({ listingId: right }));
  });

  it('falls back when nothing usable remains', () => {
    expect(connectorServerId({ listingId: '///' })).toBe('connector-eed41417e7153e64');
  });
});
