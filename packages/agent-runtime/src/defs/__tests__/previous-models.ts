import type { RuntimeModelOption, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { DEFAULT_MODEL_OPTION, resolveModelForAgent } from '../../models.js';
import { claudeDefaultEffort } from '../claude/effort.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { normalizeDiscoveredModels } from '../../core/model-discovery-shared.js';
import { expect } from 'vitest';

// Historical selections from installations predating live discovery.
const previous: Record<string, RuntimeModelOption[]> = {
  'aider': [
      DEFAULT_MODEL_OPTION,
      { id: 'sonnet', label: 'sonnet' },
      // `gpt-4o` is stale — OpenAI's GPT-5.6 family replaced the old flagship/mini/nano naming
      // with named tiers (sol/terra/luna); `sol` is the flagship `gpt-4o` mapped to, bare (no
      // `openai/` prefix) to match this list's existing LiteLLM-provider-default spelling. See
      // `packages/ui/src/features/execution/constants.ts`'s OpenAI preset and
      // `scripts/check-model-fallback-freshness.ts`.
      { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
      { id: 'deepseek/deepseek-chat', label: 'deepseek/deepseek-chat' },
      { id: 'gemini/gemini-2.0-flash', label: 'gemini/gemini-2.0-flash' },
    ],
  'claude': [
  DEFAULT_MODEL_OPTION,
  { id: 'fable', label: 'Fable (alias)' },
  { id: 'sonnet', label: 'Sonnet (alias)' },
  { id: 'opus', label: 'Opus (alias)' },
  { id: 'haiku', label: 'Haiku (alias)' },
  // Current picker cache additions; older selectable IDs remain below for pinned installs.
  { id: 'claude-opus-5-6', label: 'claude-opus-5-6' },
  { id: 'claude-sonnet-5-6', label: 'claude-sonnet-5-6' },
  { id: 'claude-opus-5-5', label: 'claude-opus-5-5' },
  { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' },
  { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
  { id: 'claude-haiku-4-5-20251001', label: 'claude-haiku-4-5-20251001' },
  { id: 'claude-fable-5-2', label: 'claude-fable-5-2' },
  { id: 'claude-fable-5-1', label: 'claude-fable-5-1' },
  { id: 'claude-fable-5', label: 'claude-fable-5' },
  { id: 'claude-opus-5', label: 'claude-opus-5' },
  { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
  { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' },
  { id: 'claude-opus-4-8', label: 'claude-opus-4-8' },
  { id: 'claude-opus-4-7', label: 'claude-opus-4-7' },
  { id: 'claude-opus-4-6', label: 'claude-opus-4-6' },
  { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' },
  { id: 'claude-opus-4-5', label: 'claude-opus-4-5' },
  { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
].map(row => {
  // Each row carries the level Claude Code runs it at with no `--effort`, for the picker to preselect.
  const level = claudeDefaultEffort({ modelId: row.id });
  return level ? { ...row, defaultReasoning: level } : row;
}),
  'codex': [
      DEFAULT_MODEL_OPTION,
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { id: 'gpt-6-astra', label: 'gpt-6-astra' },
      { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
      { id: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna' },
      { id: 'gpt-5.5', label: 'gpt-5.5' },
      { id: 'gpt-5.4', label: 'gpt-5.4' },
      { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
      { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
      // Found by the freshness guard (R13/MF3) against an older Codex install's BUNDLED catalog:
      // codex-cli 0.140.0 lists gpt-5.2 as visible when it cannot reach the backend, which is
      // exactly the population this fallback list serves.
      { id: 'gpt-5.2', label: 'gpt-5.2' },
      { id: 'gpt-5.1', label: 'gpt-5.1' },
      { id: 'gpt-5.1-codex-mini', label: 'gpt-5.1-codex-mini' },
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'gpt-5', label: 'gpt-5' },
      { id: 'o3', label: 'o3' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
  'antigravity': [
    DEFAULT_MODEL_OPTION,
    { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)' },
    { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
    { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)' },
    { id: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)' },
    { id: 'gemini-4-carbon-low', label: 'Gemini Carbon (Low)' },
    { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
    { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)' },
    { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
    { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini Hydrogen (Low)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
    { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon High' },
    { id: 'gemini-4-argon-medium', label: 'Gemini 4 Argon Medium' },
    { id: 'gemini-4-argon-low', label: 'Gemini 4 Argon Low' },
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
    { id: 'gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)' },
    { id: 'gemini-3.7-flash-medium', label: 'Gemini 3.7 Flash (Medium)' },
    { id: 'gemini-3.7-flash-low', label: 'Gemini 3.7 Flash (Low)' },
    { id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)' },
    { id: 'gemini-3.6-flash-medium', label: 'Gemini 3.6 Flash (Medium)' },
    { id: 'gemini-3.6-flash-low', label: 'Gemini 3.6 Flash (Low)' },
    { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' },
    { id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro (Low)' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Thinking)' },
    { id: 'claude-opus-4-6-thinking', label: 'Claude Opus 4.6 (Thinking)' },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
  ],
  'codebuddy': [
  DEFAULT_MODEL_OPTION,
  // GLM family (Zhipu AI)
  { id: 'glm-5.1-ioa', label: 'glm-5.1-ioa' },
  { id: 'glm-5v-turbo-ioa', label: 'glm-5v-turbo-ioa' },
  // Claude family (via Codebuddy proxy)
  { id: 'claude-opus-4.8-1m', label: 'claude-opus-4.8-1m' },
  { id: 'claude-opus-4.8', label: 'claude-opus-4.8' },
  { id: 'claude-sonnet-4.6-1m', label: 'claude-sonnet-4.6-1m' },
  { id: 'claude-haiku-4.5', label: 'claude-haiku-4.5' },
  // GPT family
  { id: 'gpt-5.5', label: 'gpt-5.5' },
  { id: 'gpt-5.4', label: 'gpt-5.4' },
  { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
  // Gemini family
  { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash' },
  // DeepSeek family
  { id: 'deepseek-v4-pro-ioa', label: 'deepseek-v4-pro-ioa' },
  { id: 'deepseek-v4-flash-ioa', label: 'deepseek-v4-flash-ioa' },
  // Kimi family
  { id: 'kimi-k2.6-ioa', label: 'kimi-k2.6-ioa' },
  // MiniMax family
  { id: 'minimax-m3-ioa', label: 'minimax-m3-ioa' },
  { id: 'minimax-m2.7-ioa', label: 'minimax-m2.7-ioa' },
],
  'cursor-agent': [
      DEFAULT_MODEL_OPTION,
      { id: 'auto', label: 'auto' },
      { id: 'sonnet-4', label: 'sonnet-4' },
      { id: 'sonnet-4-thinking', label: 'sonnet-4-thinking' },
      { id: 'gpt-5', label: 'gpt-5' },
    ],
  'hermes': [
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
  'opencode': [
      DEFAULT_MODEL_OPTION,
      {
        id: 'anthropic/claude-sonnet-5',
        label: 'anthropic/claude-sonnet-5',
      },
      { id: 'openai/gpt-5', label: 'openai/gpt-5' },
      { id: 'google/gemini-2.5-pro', label: 'google/gemini-2.5-pro' },
    ],
  'pi': [
      DEFAULT_MODEL_OPTION,
      {
        id: 'anthropic/claude-sonnet-5',
        label: 'Claude Sonnet 5 (anthropic)',
      },
      { id: 'anthropic/claude-opus-5', label: 'Claude Opus 5 (anthropic)' },
      { id: 'openai/gpt-5', label: 'GPT-5 (openai)' },
      // `o4-mini` is stale — OpenAI's GPT-5.6 family replaced the old flagship/mini/nano naming
      // with named tiers (sol/terra/luna); `terra` is the mid tier `o4-mini` mapped to. See
      // `packages/ui/src/features/execution/constants.ts`'s OpenAI preset and
      // `scripts/check-model-fallback-freshness.ts`.
      { id: 'openai/gpt-5.6-terra', label: 'GPT-5.6 Terra (openai)' },
      { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (google)' },
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (google)' },
    ],
};

export function savedChoices(def: RuntimeAgentDef) {
  return previous[def.id]!.map(row => ({
    ...row, id: resolveModelForAgent({ def, resolved: row.id })!,
  }));
}

/** Seed the same scoped cache a successful probe fills, then force the CLI offline. */
export async function afterDiscovery(def: RuntimeAgentDef, deps = offlineDiscoveryDeps()) {
  if (!def.discoverModels) throw new Error("Missing discovery");
  const cold = await def.discoverModels({ context: discoveryContext }, { deps });
  expect(cold.freshness).toBe('offline-fallback');
  expect(cold.models).toEqual([]);
  const entry = [...deps.cache.values()][0]!;
  entry.good = { ...cold, freshness: 'fresh', models: normalizeDiscoveredModels({ models: savedChoices(def) }) };
  delete entry.failed;
  delete entry.retryAt;
  const stale = await def.discoverModels({ context: discoveryContext }, { deps, force: true });
  expect(stale.freshness).toBe('stale');
  return stale;
}
