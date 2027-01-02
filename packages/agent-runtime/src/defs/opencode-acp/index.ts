import { normalizeDiscoveredModels } from '../../core/model-discovery-shared.js';
import { opencodeAgentDef } from '../opencode/index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

/** Pilot of OpenCode's native ACP mode; listed in BASE_AGENT_DEFS only after the cloud parity check passes. */
export const opencodeAcpAgentDef = {
  // Both transports share a discovery cache for this CLI. Populate it with the same evidence.
  async discoverModels(...args: Parameters<typeof opencodeAgentDef.discoverModels>) {
    const catalog = await opencodeAgentDef.discoverModels(...args);
    if (catalog.freshness !== 'offline-fallback' || catalog.models.length) return catalog;
    // The pilot retains its offline choices without populating the CLI's shared cache.
    const models = ['anthropic/claude-sonnet-5', 'openai/gpt-5', 'google/gemini-2.5-pro'].map(id => ({ id, label: id, pricing: 'unknown' as const }));
    return { ...catalog, models: normalizeDiscoveredModels({ models }) };
  },
  resolveDefaultModel: opencodeAgentDef.resolveDefaultModel,
  readQuietFailure: opencodeAgentDef.readQuietFailure,
  providerKeys: opencodeAgentDef.providerKeys,
  id: 'opencode-acp',
  limitsNativeCapabilities: true,
  name: 'OpenCode (ACP)',
  bin: opencodeAgentDef.bin,
  fallbackBins: opencodeAgentDef.fallbackBins,
  versionArgs: ['--version'],
  fallbackModels: opencodeAgentDef.fallbackModels,
  buildArgs: () => ['acp'],
  streamFormat: 'acp-json-rpc',
  liveChat: opencodeAgentDef.liveChat,
  resumesSessionViaAcpLoad: true,
  mcpHttp: true,
  externalMcpInjection: 'opencode-env-content',
  systemPromptDelivery: opencodeAgentDef.systemPromptDelivery,
  imageDelivery: 'native',
} satisfies RuntimeAgentDef;
