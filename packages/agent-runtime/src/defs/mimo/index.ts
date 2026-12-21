import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const mimoAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('mimo', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => mimoAgentDef.fallbackModels }),
  id: 'mimo',
  name: 'MiMo Code',
  bin: 'mimo',
  versionArgs: ['--version'],
  fallbackModels: [DEFAULT_MODEL_OPTION],
  buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options = {} } = {}) => {
    return ['run', '--format', 'json', ...nonDefaultFlag({ flag: '--model', value: options.model })];
  },
  promptViaStdin: true,
  streamFormat: 'json-event-stream',
  liveChat: { transport: 'acp', peerTurns: 'record-only', acpArgs: () => ['acp'] },
  eventParser: 'opencode',
  // MiMo reads MCP servers from its layered config using the same
  // JSON schema as OpenCode's `mcp` config, but under the MIMOCODE_
  // env namespace instead of OPENCODE_. The daemon serialises the
  // enabled MCP servers into MIMOCODE_CONFIG_CONTENT following the
  // same structure as OPENCODE_CONFIG_CONTENT.
  externalMcpInjection: 'mimo-env-content',
} satisfies RuntimeAgentDef;
