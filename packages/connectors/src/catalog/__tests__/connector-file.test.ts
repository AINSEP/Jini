import { expect, it } from 'vitest';
import { parseConnectorInput } from '../connector-file.js';

it('converts a pasted URL to a remote server file', () => {
  const [result] = parseConnectorInput('  https://MCP.Example/connect  ');
  expect(result).toMatchObject({
    server: { name: 'mcp.example/connect', remotes: [{ type: 'streamable-http', url: 'https://mcp.example/connect' }] },
    listing: { source: 'folder', verifiedPublisher: false },
  });
});

it('preserves server.json extensions and keeps credential values out of previews', () => {
  const result = parseConnectorInput(JSON.stringify({
    name: 'com.example/server', title: 'Example', description: 'An example server', version: '2.0.0',
    remotes: [{ type: 'sse', url: 'https://mcp.example/sse', headers: [{ name: 'Authorization', value: 'private' }] }],
    _meta: { 'com.example/metadata': { feature: 'test' } },
  }));
  expect(result[0]?.server).toMatchObject({
    _meta: { 'com.example/metadata': { feature: 'test' } },
    remotes: [{ headers: [{ name: 'Authorization', value: 'private' }] }],
  });
  expect(result[0]?.listing).toMatchObject({ title: 'Example', auth: 'headers', requiredHeaders: ['Authorization'] });
  expect(JSON.stringify(result[0]?.listing)).not.toContain('private');
});

it('splits a client block into remote and stdio server files', () => {
  const entries = parseConnectorInput(JSON.stringify({ mcpServers: {
    remote: { url: 'https://mcp.example/', type: 'http' },
    local: { command: 'sample', args: ['argument with spaces'], env: { MODE: 'test' } },
  } }));
  expect(entries.map(({ listing }) => listing.transport)).toEqual(['remote', 'local']);
  expect(entries[1]?.server._meta).toEqual({
    'ai.jini/stdio': { command: 'sample', args: ['argument with spaces'], env: { MODE: 'test' } },
  });
});

it('reports a specific error for invalid JSON and invalid endpoints', () => {
  expect(() => parseConnectorInput('{broken')).toThrow(expect.objectContaining({ code: 'CONNECTOR_FILE_INVALID_JSON' }));
  expect(() => parseConnectorInput('http://mcp.example')).toThrow(expect.objectContaining({ code: 'CONNECTOR_INVALID_URL' }));
});
