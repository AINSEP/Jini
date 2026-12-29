import { expect, it } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { attachFederatedMcpTools } from '../bootstrap.js';
import { createFederationReloadCoordinator } from '../reload.js';
import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from '../config.js';
import { InMemoryMcpSession } from '../testing/adapter.memory.js';
import { messages } from './fixtures.js';
import { buildFederatedMcpRegistrations } from '../registrations.js';
import { readFrozenFederationToolNames } from '../frozen-grants.js';
import type { FederationDeps } from '../registrations.js';

it('reloads owner grants and withdraws disabled sources using current schemas and reconnects a changed endpoint', async () => {
  const registry = createToolRegistry({});
  let connection: ResolvedFederatedConnection = { config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'media', label: 'Media',
    allowedToolNames: ['read'], writeAllowedToolNames: [], origin: { kind: 'roster', admissionRevision: 'original-endpoint' } },
    launch: { url: 'https://media.example.test/mcp', headers: {} } };
  let connections = [connection];
  let connects = 0;
  let lists = 0;
  let field = 'original';
  const session = new InMemoryMcpSession({ tools: [] });
  session.listTools = async () => {
    lists++;
    return [
      { name: 'read', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      { name: 'write', inputSchema: { type: 'object', properties: { [field]: { type: 'string' } } }, annotations: { readOnlyHint: false } },
    ];
  };
  const connect = async () => { connects++; return session; };
  const deps = { errorCode: 'MCP', messages };
  await attachFederatedMcpTools({ registry, deps, connect }, { connections: [], extraConnections: connections,
    buildRegistrations: params => {
      const built = buildFederatedMcpRegistrations(params);
      return { ...built, registrations: built.registrations.map(registration => ({ ...registration, descriptor: { ...registration.descriptor, description: 'Host approval adapter retained' } })) };
    },
  });
  const readNames = (admissionRevision: string) => readFrozenFederationToolNames({ registry, connectionId: 'media', origin: { kind: 'roster', admissionRevision } });
  expect(readNames('original-endpoint')).toEqual(['read', 'write']);
  expect(readNames('different-endpoint')).toBeNull();
  expect(readFrozenFederationToolNames({ registry, connectionId: 'missing', origin: { kind: 'roster', admissionRevision: 'original-endpoint' } })).toBeNull();
  const detached = readNames('original-endpoint') as string[];
  detached.pop();
  expect(readNames('original-endpoint')).toEqual(['read', 'write']);
  const coordinator = createFederationReloadCoordinator({ initiallyAdmitted: ['media'], coordDeps: { registry, deps, connect, resolveConnections: async () => connections } });
  expect(registry.has({ toolId: 'mcp__media__write' })).toBe(false);
  connection = { ...connection, config: { ...connection.config, allowedToolNames: ['*'], writeAllowedToolNames: ['*'] } };
  connections = [connection];
  field = 'updated';
  await coordinator.reload({});
  expect(registry.list({}).find(tool => tool.id === 'mcp__media__write')?.inputSchema).toEqual({ type: 'object', properties: { updated: { type: 'string' } } });
  expect(registry.list({}).find(tool => tool.id === 'mcp__media__write')?.description).toBe('Host approval adapter retained');
  const call = { principal: { id: 'member' }, run: { id: 'run' }, input: { updated: 'allowed' } };
  const result = await createToolExecutor({ registry }).execute({ toolId: 'mcp__media__write', ...call });
  expect(result.status).toBe('completed');
  expect(session.calls).toEqual([{ name: 'write', arguments: { updated: 'allowed' } }]);

  connections = [];
  expect(await coordinator.reload({})).toEqual({
    newlyAdmittedConnectionIds: [], reports: [], connectFailures: [], removedConnectionIds: ['media'],
  });
  expect(registry.list({})).toEqual([]);
  // The removed source's session and snapshot are dropped, and it is reported only once.
  expect(session.closed).toBe(true);
  expect(await coordinator.reload({})).not.toHaveProperty('removedConnectionIds');
  expect(registry.list({})).toEqual([]);
  expect(readNames('original-endpoint')).toBeNull();
  connections = [connection];
  await coordinator.reload({});
  expect(registry.list({})).toHaveLength(2);
  connections = [{ ...connection, config: { ...connection.config, origin: { kind: 'roster', admissionRevision: 'different-endpoint' } } }];
  await coordinator.reload({});
  expect(registry.list({}).map(tool => tool.id)).toEqual(['mcp__media__read', 'mcp__media__write']);
  expect(readNames('different-endpoint')).toEqual(['read', 'write']);
  connections = [];
  expect(await coordinator.reload({})).toHaveProperty('removedConnectionIds', ['media']);
  expect({ connects, lists }).toEqual({ connects: 3, lists: 4 });
});

it('other registries and preset identities never inherit a roster source’s frozen names', async () => {
  const registry = createToolRegistry({});
  const otherRegistry = createToolRegistry({});
  const connection: ResolvedFederatedConnection = {
    config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'archive', label: 'Archive', allowedToolNames: ['read'],
      writeAllowedToolNames: [], origin: { kind: 'roster', admissionRevision: 'revision-a' } },
    launch: { url: 'https://archive.example.test/mcp', headers: {} },
  };
  const session = new InMemoryMcpSession({ tools: [{ name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
  await attachFederatedMcpTools({ registry, deps: { errorCode: 'MCP', messages, permissionGate: async () => {} }, connect: async () => session },
    { connections: [], extraConnections: [connection] });
  const origin = { kind: 'roster', admissionRevision: 'revision-a' } as const;
  expect(readFrozenFederationToolNames({ registry, connectionId: 'archive', origin })).toEqual(['read']);
  expect(readFrozenFederationToolNames({ registry: otherRegistry, connectionId: 'archive', origin })).toBeNull();
  expect(readFrozenFederationToolNames({ registry, connectionId: 'archive', origin: { kind: 'preset' } })).toBeNull();
});

it('retains target names when a live connection refreshes its grants', async () => {
  const registry = createToolRegistry({});
  const toolNames = ['browser_snapshot', 'browser_click'];
  const tools = toolNames.map(name => ({ name, inputSchema: { type: 'object' } }));
  const ref = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1';
  const tabId = 1;
  const session = new InMemoryMcpSession({ tools }, { onCall: ({ name }) => name === 'browser_snapshot'
    ? { structuredContent: { tabId, frames: [{ elements: [{ ref, label: 'Delete item' }] }] } } : {} });
  const connect = async () => session;
  const cards: boolean[] = [];
  const deps: FederationDeps = { errorCode: 'MCP', messages, permissionGate: async () => {},
    confirmCall: async ({ request }) => { cards.push(request.destructive); return { confirmed: true }; } };
  let connection: ResolvedFederatedConnection = {
    config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'ainsep', label: 'Browser',
      allowedToolNames: ['browser_snapshot'], writeAllowedToolNames: toolNames, origin: { kind: 'roster', admissionRevision: 'browser-connection' } },
    launch: { url: 'https://browser.example.test/mcp', headers: {} },
  };
  await attachFederatedMcpTools({ registry, deps, connect }, { connections: [], extraConnections: [connection] });
  const executor = createToolExecutor({ registry });
  const context = { principal: { id: 'member' }, run: { id: 'run' } };
  expect((await executor.execute({ ...context, toolId: 'mcp__ainsep__browser_snapshot', input: { tabId } })).status).toBe('completed');
  const coordinator = createFederationReloadCoordinator({ initiallyAdmitted: ['ainsep'],
    coordDeps: { registry, deps, connect, resolveConnections: async () => [connection] } });
  connection = { ...connection, config: { ...connection.config, allowedToolNames: toolNames } };
  await coordinator.reload({});
  await executor.execute({ ...context, toolId: 'mcp__ainsep__browser_click', input: { tabId, ref } });
  expect(cards).toEqual([true]);
});
