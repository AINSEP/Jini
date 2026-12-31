import { opencodeAgentDef } from '../opencode/index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

/** Pilot of OpenCode's native ACP mode; listed in BASE_AGENT_DEFS only after the cloud parity check passes. */
export const opencodeAcpAgentDef = {
  // Both transports share a discovery cache for this CLI. Populate it with the same evidence.
  discoverModels: opencodeAgentDef.discoverModels,
  resolveDefaultModel: opencodeAgentDef.resolveDefaultModel,
  providerKeys: opencodeAgentDef.providerKeys,
  id: 'opencode-acp',
  name: 'OpenCode (ACP)',
  bin: opencodeAgentDef.bin,
  fallbackBins: opencodeAgentDef.fallbackBins,
  versionArgs: ['--version'],
  fallbackModels: opencodeAgentDef.fallbackModels,
  fallbackModelsAssertedAt: opencodeAgentDef.fallbackModelsAssertedAt,
  buildArgs: () => ['acp'],
  streamFormat: 'acp-json-rpc',
  liveChat: { transport: 'acp', peerTurns: 'record-only' },
  resumesSessionViaAcpLoad: true,
  mcpHttp: true,
  externalMcpInjection: 'opencode-env-content',
  systemPromptDelivery: opencodeAgentDef.systemPromptDelivery,
  imageDelivery: 'native',
} satisfies RuntimeAgentDef;
