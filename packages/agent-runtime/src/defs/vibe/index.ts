import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { ACP_NATIVE_DELIVERY, DEFAULT_MODEL_OPTION } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const vibeAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('vibe', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => vibeAgentDef.fallbackModels }),
    id: 'vibe',
    name: 'Mistral Vibe CLI',
    bin: 'vibe-acp',
    versionArgs: ['--version'],
    fallbackModels: [DEFAULT_MODEL_OPTION],
    buildArgs: () => [],
    streamFormat: 'acp-json-rpc',
    liveChat: { transport: 'acp', peerTurns: 'record-only' },
    ...ACP_NATIVE_DELIVERY,
} satisfies RuntimeAgentDef;
