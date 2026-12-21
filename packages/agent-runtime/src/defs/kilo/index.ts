import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { ACP_NATIVE_DELIVERY, DEFAULT_MODEL_OPTION } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const kiloAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('kilo', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => kiloAgentDef.fallbackModels }),
    id: 'kilo',
    name: 'Kilo',
    bin: 'kilo',
    versionArgs: ['--version'],
    fallbackModels: [DEFAULT_MODEL_OPTION],
    buildArgs: () => ['acp'],
    streamFormat: 'acp-json-rpc',
    liveChat: { transport: 'acp', peerTurns: 'record-only' },
    ...ACP_NATIVE_DELIVERY,
} satisfies RuntimeAgentDef;
