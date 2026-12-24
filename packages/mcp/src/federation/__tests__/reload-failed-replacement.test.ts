import { expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { attachFederatedMcpTools } from '../bootstrap.js';
import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from '../config.js';
import { createFederationReloadCoordinator, type FederationReloadResult } from '../reload.js';
import { createFederationRuntime } from '../runtime.js';
import { InMemoryMcpSession } from '../testing/adapter.memory.js';
import { messages } from './fixtures.js';

const TOOL = { name: 'read', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };

function media(admissionRevision: string): ResolvedFederatedConnection {
  return {
    config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'media', label: 'Media', allowedToolNames: ['read'],
      writeAllowedToolNames: [], origin: { kind: 'roster', admissionRevision } },
    launch: { url: 'https://media.example.test/mcp', headers: {} },
  };
}

/** A runtime over the real boot pass and reload coordinator, with a server that can be taken offline. */
async function start({ offline = false } = {}) {
  const registry = createToolRegistry({});
  const server = { offline, connections: [media('revision-1')] };
  const deps = { errorCode: 'MCP', messages, permissionGate: async () => {} };
  const connect = async () => {
    if (server.offline) throw new Error('server offline');
    return new InMemoryMcpSession({ tools: [TOOL] });
  };
  const results: FederationReloadResult[] = [];
  const onAdmitted = vi.fn();
  const runtime = createFederationRuntime({
    resolveConnections: async () => server.connections,
    boot: ({ extraConnections }) => attachFederatedMcpTools({ registry, deps, connect }, { connections: [], extraConnections }),
    resolvePresetConnections: () => [],
    createReloadCoordinator: ({ resolveConnections, initiallyAdmitted, initiallyAwaitingGrants }) => {
      const coordinator = createFederationReloadCoordinator({ initiallyAdmitted,
        coordDeps: { registry, deps, connect, resolveConnections } }, { initiallyAwaitingGrants });
      return { reload: async () => { const result = await coordinator.reload({}); results.push(result); return result; } };
    },
    messages, logger: { info: () => {}, warn: () => {} },
  }, { onAdmitted });
  await runtime.start();
  const entries = () => ({ reports: runtime.reports().map(entry => entry.connectionId), failures: [...runtime.connectFailures()] });
  return { registry, server, runtime, results, onAdmitted, entries };
}

const failure = { connectionId: 'media', reason: 'server offline' };

it('shows only the failure while a changed server cannot reconnect, and nothing once it is disabled', async () => {
  const { registry, server, runtime, results, onAdmitted, entries } = await start();
  server.offline = true;
  server.connections = [media('revision-2')];
  await runtime.reload();
  // The old tools are gone, so the old admission goes too, and hosts are told to drop them.
  expect(registry.list({})).toEqual([]);
  expect(entries()).toEqual({ reports: [], failures: [failure] });
  expect(onAdmitted).toHaveBeenCalledTimes(1);

  await runtime.reload();
  expect(entries()).toEqual({ reports: [], failures: [failure] });
  expect(onAdmitted).toHaveBeenCalledTimes(1);

  server.connections = [];
  await runtime.reload();
  expect(results.at(-1)).toHaveProperty('removedConnectionIds', ['media']);
  expect(entries()).toEqual({ reports: [], failures: [] });
  await runtime.reload();
  expect(results.at(-1)).not.toHaveProperty('removedConnectionIds');
});

it('forgets a failure from boot when that server is disabled before any reload reached it', async () => {
  const { server, runtime, entries } = await start({ offline: true });
  expect(entries()).toEqual({ reports: [], failures: [failure] });
  server.connections = [];
  await runtime.reload();
  expect(entries()).toEqual({ reports: [], failures: [] });
});
