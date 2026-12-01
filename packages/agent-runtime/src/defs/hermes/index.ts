import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { detectAcpModels } from '../../acp-model-probe.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const hermesAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('hermes', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => hermesAgentDef.fallbackModels }),
    id: 'hermes',
    name: 'Hermes',
    bin: 'hermes',
    versionArgs: ['--version'],
    fetchModels: async ({ resolvedBin, env }, { acpModelProbe } = {}) =>
      (({ bin, args, ...optionalArgs }: Parameters<typeof detectAcpModels>[0] & NonNullable<Parameters<typeof detectAcpModels>[1]>) => detectAcpModels({ bin, args }, optionalArgs))({
        ...(acpModelProbe ? { probe: acpModelProbe } : {}),
        bin: resolvedBin,
        args: ['acp', '--accept-hooks'],
        env,
        timeoutMs: 15_000,
        defaultModelOption: DEFAULT_MODEL_OPTION,
      }),
    // Used only when `fetchModels` (which calls `hermes acp` to enumerate
    // the user's actually-installed providers) fails — e.g. Hermes isn't on
    // PATH yet. The list doubles as discovery hints in the model picker so a
    // user who hasn't installed Hermes still sees what becomes available
    // after `hermes auth add xai-oauth` (xAI · SuperGrok subscription) or
    // `hermes auth add openai` (Codex). Reference: https://x.ai/news/grok-hermes.
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      // xAI Grok — available via SuperGrok OAuth (`hermes auth add xai-oauth`)
      // or XAI_API_KEY in `~/.hermes/.env`.
      { id: 'grok-4.3', label: 'grok-4.3 (xAI · default)' },
      {
        id: 'grok-4.20-reasoning',
        label: 'grok-4.20-reasoning (xAI · deep)',
      },
      {
        id: 'grok-4.20-0309-non-reasoning',
        label: 'grok-4.20-non-reasoning (xAI · fast)',
      },
      {
        id: 'grok-4.20-multi-agent-0309',
        label: 'grok-4.20-multi-agent (xAI · orchestration)',
      },
      // OpenAI Codex.
      { id: 'openai-codex:gpt-5.5', label: 'gpt-5.5 (openai-codex:gpt-5.5)' },
      { id: 'openai-codex:gpt-5.4', label: 'gpt-5.4 (openai-codex:gpt-5.4)' },
      {
        id: 'openai-codex:gpt-5.4-mini',
        label: 'gpt-5.4-mini (openai-codex:gpt-5.4-mini)',
      },
    ],
    buildArgs: () => ['acp', '--accept-hooks'],
    streamFormat: 'acp-json-rpc',
    mcpDiscovery: 'mature-acp',
    externalMcpInjection: 'acp-merge',
    // ACP's `resource_link` prompt blocks carry images natively for every
    // `acp-json-rpc` def — see `types.ts#RuntimeAgentDef.imageDelivery`'s doc.
    imageDelivery: 'native',
} satisfies RuntimeAgentDef;
