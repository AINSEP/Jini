import { describe, expect, it } from 'vitest';
import { isSameEndpointUrl } from '../endpoint-url.js';
import { findAgentPluginMcpServerDefaults } from '../federate-mcp.js';

describe('a stored connection URL and the declared one', () => {
  it.each([
    ['https://mcp.example.test/', 'https://mcp.example.test'],
    ['https://mcp.example.test/', 'https://MCP.example.test:443'],
    ['https://mcp.example.test/mcp', 'https://mcp.example.test/mcp'],
  ])('name one endpoint when they differ only in serialization: %s and %s', (stored, declared) => {
    expect(isSameEndpointUrl({ stored, declared })).toBe(true);
  });

  it.each([
    ['https://mcp.example.test/mcp/', 'https://mcp.example.test/mcp'],
    ['https://mcp.example.test/', 'http://mcp.example.test'],
    ['https://mcp.example.test/', 'https://mcp.example.test.attacker.test'],
    ['https://mcp.example.test:8443/', 'https://mcp.example.test'],
    ['https://mcp.example.test/?tenant=a', 'https://mcp.example.test/?tenant=b'],
    [null, 'https://mcp.example.test'],
    ['not a url', 'also not a url'],
  ])('stay different endpoints: %s and %s', (stored, declared) => {
    expect(isSameEndpointUrl({ stored, declared })).toBe(false);
  });

  it('gives a plugin\'s own row its declared default tools when the declaration is a bare origin', () => {
    const defaultTools = { allow: ['search'], write: [] };
    const servers = { example: { type: 'streamable-http' as const, url: 'https://mcp.example.test', authMode: 'oauth' as const, defaultTools } };
    expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: 'example', url: 'https://mcp.example.test/' } })).toEqual(defaultTools);
    expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: 'example', url: 'https://other.example.test/' } })).toBeNull();
  });
});
