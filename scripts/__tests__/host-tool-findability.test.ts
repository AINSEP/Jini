import { expect, test } from 'vitest';
import { createSearchEnricher } from '../../packages/core/src/tool-catalog-memory.js';
import type { AgentToolDefinition, ToolDescriptor, ToolMetadataById } from '../../packages/core/src/index.js';
import { toolMetadata as dnsMetadata } from '../../packages/core/src/tool-metadata/domain-dns.js';
import { toolMetadata as sourceControlMetadata } from '../../packages/core/src/tool-metadata/source-control.js';
import { dnsChangeAgentToolCatalog } from '../../packages/devops/src/dns/site/dns-tools.js';
import { mailDnsAgentToolCatalog } from '../../packages/devops/src/dns/site/mail-dns-tools.js';
import { domainDnsAgentToolCatalog } from '../../packages/devops/src/dns/site/tools.js';
import { createSourceControlAgentToolCatalog } from '../../packages/devops/src/source-control/site/agent-tools.js';
import { fileReadToolDescriptor } from '../../packages/file-processor/src/base/tool.js';
import { assembleRunToolHost } from '../../packages/mcp/src/server/run-tool-host.js';
import { createToolResultPages } from '../../packages/mcp/src/server/tool-result-pages.js';
import { buildRegistration, createSurfaceExchangeStore } from '../../packages/mcp/src/tools/ask-choice/__tests__/fixtures.js';
import { assertToolCatalogFindability, createMemoryCatalogStoreFactory } from '../../packages/registry/src/tool-catalog-builder/index.js';

function descriptorsFrom(
  definitions: readonly (Pick<AgentToolDefinition, 'name' | 'description' | 'purpose' | 'metadata'>)[],
  metadata: ToolMetadataById = {},
): ToolDescriptor[] {
  return definitions.map(({ name, description, purpose, metadata: authored }) => ({
    id: name,
    description,
    ...(purpose === undefined ? {} : { purpose }),
    metadata: authored ?? metadata[name] ?? {},
  }));
}

test('host tools rank in the top three for each authored request', async () => {
  const { required } = await assembleRunToolHost({ runId: 'findability', resolveBaseUrl: () => 'http://localhost' }, {
    componentCatalog: true, activeContext: true, runManagement: true, agentList: true, messageRelayNonce: '0'.repeat(48),
  });
  const descriptors = [
    ...descriptorsFrom([...required.tools, createToolResultPages({}).tool]),
    ...descriptorsFrom([...domainDnsAgentToolCatalog, ...dnsChangeAgentToolCatalog, ...mailDnsAgentToolCatalog], dnsMetadata),
    ...descriptorsFrom(createSourceControlAgentToolCatalog({ credentialSaveToolId: 'save_credentials' }), sourceControlMetadata),
    fileReadToolDescriptor,
    buildRegistration(createSurfaceExchangeStore()).descriptor,
  ];
  for (const { id, metadata } of descriptors) {
    expect(metadata?.search?.queries?.length ?? 0, id).toBeGreaterThanOrEqual(3);
    expect(metadata?.search?.queries?.length ?? 0, id).toBeLessThanOrEqual(5);
  }
  const report = assertToolCatalogFindability({
    source: { list: () => descriptors },
    storeFactory: createMemoryCatalogStoreFactory({}),
    enricher: createSearchEnricher({ marker: ' — keywords: ', keywords: {}, questions: {} }),
    classifier: { classify: () => 'host' },
    clock: { nowMs: () => 0 },
  });
  expect(report.queriesChecked).toBeGreaterThanOrEqual(descriptors.length * 3);
});
