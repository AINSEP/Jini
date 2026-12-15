import type { RuntimeReasoningOption } from '@jini-ai/core/contracts/agents';
import { PICKER_REASONING_OPTIONS } from '../../core/model-discovery-shared.js';

/**
 * The effort levels the picker offers for `claude --effort`. The CLI also accepts `max`
 * (`claude --help`, 2.1.347: "low, medium, high, xhigh, max"), but the owner's rule is low through
 * xhigh only. There is no synthetic entry: a reasoning's synthetic Default that keeps its own
 * label, separate from the model default, hid the level a run actually gets.
 */
export const CLAUDE_REASONING_OPTIONS: RuntimeReasoningOption[] = [...PICKER_REASONING_OPTIONS];

/**
 * The level Claude Code runs at without `--effort` for the current models and for its aliases.
 * Claude Code's model-config docs (code.claude.com/docs/en/model-config, read 2026-12-14): "Fable
 * 5.2, Opus 5.5, Sonnet 5.5, and Haiku 5.5 default to `medium`". The `default` selection and the
 * `opus`/`sonnet`/`haiku`/`fable` aliases resolve to those models (initialize probe, 2.1.347).
 */
export const CLAUDE_DEFAULT_EFFORT = 'medium';

/**
 * The level Claude Code runs at without `--effort` for one model, per the same docs page: Opus 4.7
 * defaults to `xhigh`, the 5.5 generation and Fable 5.2 to `medium`, and every other model in the
 * effort table to `high`. Dotted ids (Codebuddy's `claude-opus-4.8`) match too.
 *
 * @param modelId - A concrete Claude model id, or an alias.
 * @returns The model's default level, or `undefined` for an alias or a non-Claude id, which then
 * takes the agent-wide `CLAUDE_DEFAULT_EFFORT`.
 * @complexity O(n) in the id length.
 */
export function claudeDefaultEffort({ modelId }: { modelId: string }, _optional: Record<string, never> = {}): string | undefined {
  const id = modelId.toLowerCase().replace(/\./g, '-');
  if (/opus-4-7(?!\d)/.test(id)) return 'xhigh';
  if (/(?:fable-5-2|opus-5-5|sonnet-5-5|haiku-5-5)(?!\d)/.test(id)) return 'medium';
  if (/claude-(?:opus|sonnet|haiku|fable)-\d/.test(id)) return 'high';
  return undefined;
}
