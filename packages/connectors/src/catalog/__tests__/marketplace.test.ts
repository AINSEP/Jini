import { expect, it } from 'vitest';
import { curatedFromConfig } from '../curated.js';
import { marketplaceListings } from '../marketplace.js';
import { sample } from './samples.js';
import { createRegistryClient } from '../registry-client.js';

const curated = curatedFromConfig({ entries: [sample('notion'), sample('linear')] });

function remote(name: string, version: string, url: string) {
  return { server: { name, version, remotes: [{ type: 'streamable-http', url }] } };
}

it('deduplicates Linear versions from the registry and keeps the curated badge', async () => {
  const client = createRegistryClient({ fetch: async () => Response.json({ servers: [
    remote('app.linear/linear', '1.9.0', 'https://mcp.linear.app/mcp'),
    remote('app.linear/linear', '1.10.0', 'https://mcp.linear.app/mcp'),
    remote('app.linear/linear', '1.10.0-beta', 'https://mcp.linear.app/mcp'),
  ] }) });
  const page = await client.list({ search: 'linear' });
  expect(marketplaceListings({ curated, search: 'linear', registry: page.listings })).toMatchObject([
    { name: 'app.linear/linear', version: '1.10.0', source: 'curated', verifiedPublisher: true },
  ]);
});

it('ranks official Notion and publisher-verified servers above third-party matches', async () => {
  const client = createRegistryClient({
    verifiedNamespaces: ['com.publisher'],
    fetch: async () => Response.json({ servers: [
      remote('io.smithery/notion', '1.0.0', 'https://smithery.example/mcp'),
      remote('com.other/notion', '1.0.0', 'https://other.example/mcp'),
      remote('com.publisher/notion', '1.0.0', 'https://publisher.example/mcp'),
    ] }),
  });
  const page = await client.list({ search: 'notion' });
  expect(marketplaceListings({ curated, search: 'notion', registry: page.listings }).map(({ name, verifiedPublisher, source }) =>
    [name, verifiedPublisher, source])).toEqual([
    ['com.notion/mcp', true, 'curated'],
    ['com.publisher/notion', true, 'registry'],
    ['io.smithery/notion', false, 'registry'],
    ['com.other/notion', false, 'registry'],
  ]);
});

it('drops a registry row that repeats a host endpoint under another name', async () => {
  const client = createRegistryClient({ fetch: async () => Response.json({ servers: [
    remote('io.copy/linear', '9.0.0', 'https://mcp.linear.app/mcp'),
  ] }) });
  const page = await client.list({ search: 'linear' });
  expect(marketplaceListings({ curated, search: 'linear', registry: page.listings }).map(({ source }) => source))
    .toEqual(['curated']);
});
