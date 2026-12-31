import { createAgentModelDiscovery } from '../../model-discovery-native.js';
import { ACP_NATIVE_DELIVERY, DEFAULT_MODEL_OPTION } from '../shared.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export const hermesAgentDef = {
  // UNVERIFIED live integration locally; source/category and limits are documented in model-discovery-adapters.ts.
  ...createAgentModelDiscovery('hermes', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => hermesAgentDef.fallbackModels }),
    id: 'hermes',
    name: 'Hermes',
    bin: 'hermes',
    versionArgs: ['--version'],
    // Used when native discovery of the user's providers fails — e.g. Hermes isn't on
    // PATH yet. Only the CLI default: what a user's own sign-ins add (`hermes auth add xai-oauth`
    // for an xAI · SuperGrok subscription, or `hermes auth add openai` for Codex) is listed by
    // discovery. Reference: https://x.ai/news/grok-hermes.
    // Historical selection criteria for the static rows replaced by live discovery.
    // Used when native discovery of the user's providers fails — e.g. Hermes isn't on
    // PATH yet. The list doubles as discovery hints in the model picker so a
    // user who hasn't installed Hermes still sees what becomes available
    // after `hermes auth add xai-oauth` (xAI · SuperGrok subscription) or
    // `hermes auth add openai` (Codex). Reference: https://x.ai/news/grok-hermes.

      // xAI Grok — available via SuperGrok OAuth (`hermes auth add xai-oauth`)
      // or XAI_API_KEY in `~/.hermes/.env`.

    fallbackModels: [DEFAULT_MODEL_OPTION],
    buildArgs: () => ['acp', '--accept-hooks'],
    streamFormat: 'acp-json-rpc',
    liveChat: { transport: 'acp', peerTurns: 'record-only' },
    ...ACP_NATIVE_DELIVERY,
} satisfies RuntimeAgentDef;
