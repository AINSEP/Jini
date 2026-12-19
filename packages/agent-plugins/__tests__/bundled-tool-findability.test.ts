import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { defineTool, type AgentToolDefinition, type ToolDescriptor } from '@jini-ai/core';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { pluginToolIdFor } from '@jini-ai/plugins/host';
import { expect, test } from 'vitest';
import { assertToolCatalogFindability, createMemoryCatalogStoreFactory } from '../../registry/src/tool-catalog-builder/index.js';
import {
  agentPluginSearchToolCatalog, buildAgentPluginToolRegistrations, buildPluginMemoryRegistrations,
  createProviderStatusTools, pluginNoteToolCatalog, pluginUiLookToolCatalog,
} from '../src/lifecycle/host-tools/index.js';
import type { ApplyHostToolApprovalPolicy } from '../src/lifecycle/host-tools/ports.js';
import { buildAdminSurfaceActionTools } from '../src/admin-surfaces/action-tools.js';
import { parseAdminSurfacesFile } from '../src/admin-surfaces/descriptor.js';
import { parseAgentPluginToolsFile } from '../src/lifecycle/tools/manifest.js';

const root = new URL('../', import.meta.url);
const permission = 'plugins.use';

function manifestTools(): ToolDescriptor[] {
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(({ name }) => {
    const folder = new URL(`${name}/`, root);
    // Other plugin packages primarily contribute skills, services, or remotely owned MCP tools.
    if (!readdirSync(folder).includes('jini-agent-tools.json')) return [];
    const { extensions } = JSON.parse(readFileSync(new URL('plugin.json', folder), 'utf8'));
    const parsed = parseAgentPluginToolsFile({ raw: readFileSync(new URL('jini-agent-tools.json', folder), 'utf8') });
    if (!parsed.ok) throw new Error(`${name}: ${parsed.reason}`);
    return parsed.descriptors.map(({ name: localName, purpose, metadata, description, inputSchema }) =>
      defineTool({ id: pluginToolIdFor({ pluginId: extensions.jini.id, name: localName }), purpose: purpose ?? '',
        description, inputSchema, ...(metadata === undefined ? {} : { metadata }) }));
  });
}

function adminActionTools(): ToolDescriptor[] {
  const folder = new URL('google-workspace/', root);
  const { extensions } = JSON.parse(readFileSync(new URL('plugin.json', folder), 'utf8'));
  const parsed = parseAdminSurfacesFile({ raw: readFileSync(new URL('jini-admin-surfaces.json', folder), 'utf8') });
  if (!parsed.ok) throw new Error(parsed.reason);
  const unexpected = () => { throw new Error('Search must not execute or authorize a tool.'); };
  const actions = buildAdminSurfaceActionTools({
    surfaces: parsed.descriptors.map(descriptor => ({ pluginId: extensions.jini.id, descriptor })),
    handlersFor: unexpected, authorize: unexpected,
  });
  return actions.map(({ pluginId, tool: { name, purpose, description, inputSchema, metadata } }) =>
    defineTool({ id: pluginToolIdFor({ pluginId, name }), purpose: purpose ?? '', description, inputSchema,
      ...(metadata === undefined ? {} : { metadata }) }));
}

function staticHostTools(): AgentToolDefinition[] {
  const status = createProviderStatusTools({
    metadata: {}, authorization: { permission }, catalogModule: 'findability',
    messages: { description: 'See missing setup fields and where the configuration is saved.',
      pluginIdDescription: 'Filter by installed provider ID.',
      unknownPlugin: () => 'Unknown provider', unexpectedInput: 'Unexpected input' },
  });
  return [...agentPluginSearchToolCatalog({ permission }), ...pluginNoteToolCatalog({ permission }),
    ...pluginUiLookToolCatalog({ permission }), ...status.providerStatusAgentToolCatalog];
}

function dynamicHostTools(): ToolDescriptor[] {
  const source = {
    id: 'p_document_design', pluginId: 'example/document-design', archiveDigest: 'example',
    description: 'Read guidance about designing documents.', defaultSkillName: 'document-design',
    skills: [{ name: 'document-design', summary: 'Design polished documents.', markdown: 'Use clear headings.' }],
  };
  // These ports are never called during registration or search.
  const withExtensionApprovalPolicy: ApplyHostToolApprovalPolicy = ({ registration }) => registration;
  const permissions = { use: permission, enable: 'plugins.enable' };
  const skills = buildAgentPluginToolRegistrations({
    sources: [source], gate: { isCallable: async () => true }, withExtensionApprovalPolicy, ports: { permissions },
  });
  const memory = buildPluginMemoryRegistrations({
    sources: [source], workspaceId: 'fixture', gate: { isCallable: async () => true }, withExtensionApprovalPolicy,
    ports: { permissions, memory: {} as Parameters<typeof buildPluginMemoryRegistrations>[0]['ports']['memory'] },
  });
  return [...skills, ...memory].map(({ descriptor }) => descriptor);
}

function mediaProxyTools(): ToolDescriptor[] {
  const server = new URL('higgsfield-media/server.mjs', root);
  const proc = spawnSync(process.execPath, [server.pathname], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', encoding: 'utf8', timeout: 10_000,
  });
  expect(proc.status, proc.stderr).toBe(0);
  const { result } = JSON.parse(proc.stdout);
  return result.tools.map(({ name, title, description, inputSchema, _meta }: {
    name: string; title: string; description: string; inputSchema: Record<string, unknown>;
    _meta: { search: NonNullable<NonNullable<ToolDescriptor['metadata']>['search']> };
  }) => defineTool({ id: name, purpose: description.split('\n')[0]!, description, inputSchema,
    metadata: { title, search: _meta.search } }));
}

test('all bundled tool types rank in the top three for every declared example request', () => {
  const descriptors = [...manifestTools(), ...adminActionTools(), ...dynamicHostTools(), ...mediaProxyTools(),
    ...staticHostTools().map(({ name, ...tool }) => ({ id: name, ...tool }))];
  for (const { id, purpose, metadata } of descriptors) {
    expect(purpose?.length, id).toBeGreaterThan(0);
    expect(purpose?.length, id).toBeLessThanOrEqual(120);
    expect(metadata?.search?.keywords?.trim().split(/\s+/).length, id).toBeGreaterThanOrEqual(8);
    expect(metadata?.search?.queries?.length, id).toBeGreaterThanOrEqual(3);
    expect(metadata?.search?.queries?.length, id).toBeLessThanOrEqual(5);
  }
  const report = assertToolCatalogFindability({
    source: { list: () => descriptors }, storeFactory: createMemoryCatalogStoreFactory({}),
    enricher: createSearchEnricher({ marker: ' — keywords: ', keywords: {}, questions: {} }),
    classifier: { classify: () => 'plugin' }, clock: { nowMs: () => 0 },
  });
  console.info('Bundled plugin findability', JSON.stringify(report));
});
