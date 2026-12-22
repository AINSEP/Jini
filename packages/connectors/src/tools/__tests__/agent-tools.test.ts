import { describe, expect, it } from 'vitest';
import { connectorsDerivedRisk, CONNECTORS_MANAGE_PERMISSION, getConnectorsAgentToolCatalog } from '../index.js';

const catalog = getConnectorsAgentToolCatalog();

describe('connector agent tool catalog', () => {
  it('publishes find then connect', () => {
    expect(catalog.map((tool) => tool.name)).toEqual(['find_connector', 'connect_connector', 'list_connectors']);
  });

  it('gives every tool a description, permission, schema and matching risk', () => {
    for (const tool of catalog) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.authorization.permission).toBe(CONNECTORS_MANAGE_PERMISSION);
      expect(tool.inputSchema).toBeDefined();
      expect(connectorsDerivedRisk.get(tool.name)).toBe(tool.sideEffects);
    }
  });

  it('makes finding read-only and connecting a direct write', () => {
    const find = catalog.find((tool) => tool.name === 'find_connector');
    const connect = catalog.find((tool) => tool.name === 'connect_connector');
    expect(find?.sideEffects).toBe('none');
    expect(connect?.sideEffects).toBe('mutates-durable-state');
    expect(connect?.metadata?.approval).toEqual({ class: 'edit', confirmation: 'direct' });
  });

  it('requires a query to find and exactly one of id or url to connect', () => {
    const find = catalog.find((tool) => tool.name === 'find_connector');
    const connect = catalog.find((tool) => tool.name === 'connect_connector');
    expect(find?.inputSchema.required).toEqual(['query']);
    expect(connect?.inputSchema.oneOf).toEqual([{ required: ['id'] }, { required: ['url'] }]);
  });
});
