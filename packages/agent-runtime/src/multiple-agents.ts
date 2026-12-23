/** Tells the agent when to hand work to a subagent and when not to. */
export const MULTIPLE_AGENTS_GUIDANCE =
  'Delegate multi-step or output-heavy work (large reads, many-file edits, research, visual checks) to subagents and keep only their summaries in the main chat. ' +
  'Run independent parts in parallel. Do small single calls directly; do not start a subagent for a one-step task.';

/** What a saved "Use multiple agents" choice means for one run. */
export interface MultipleAgentsRun {
  /** The run's `nativeCapabilities.subagents` value. */
  subagents: boolean;
  /** Text to add to the run's system guidance; empty adds nothing. */
  guidance: string;
}

/**
 * Turns the saved choice into the run's subagent permission and guidance. Off denies subagents. On
 * allows them and, when the runtime declares a native subagent tool (`agentSupportsSubagents`), also
 * tells the agent to use them: permission alone rarely changes what an agent does.
 *
 * @complexity Time/space: O(1).
 */
export function resolveMultipleAgents(
  { on, supportsSubagents }: { on: boolean; supportsSubagents: boolean }, _optional: Record<string, never> = {},
): MultipleAgentsRun {
  return { subagents: on, guidance: on && supportsSubagents ? MULTIPLE_AGENTS_GUIDANCE : '' };
}
