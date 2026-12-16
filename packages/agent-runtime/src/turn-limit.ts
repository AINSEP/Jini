/** @file The neutral turn-cap vocabulary shared by the direct provider loops and the CLI stream parsers. */

/** The terminal reason for a run that used its tool/turn budget; hosts key their "Continue" offer off it. */
export const MAX_TOOL_TURNS_REASON = 'max_tool_turns';

/**
 * Vendor stop codes that mean a turn/step ceiling rather than a finished answer:
 * ACP's `max_turn_requests`, Claude Code's `error_max_turns` result subtype / `max_turns` stop.
 */
const CLI_TURN_LIMIT_SIGNALS: ReadonlySet<string> = new Set(['max_turn_requests', 'error_max_turns', 'max_turns']);

/**
 * Maps a CLI agent's own turn-limit signal onto the verdict the direct-provider loop emits, so a
 * capped CLI run is not indistinguishable from a completed one. `subtype` covers CLIs that report
 * the cap out of band (Claude Code's `error_max_turns` result frame, which often carries no stop
 * reason at all); `stopReason` covers those that put it in the stop code (ACP's
 * `max_turn_requests`). Anything else returns null, leaving the normal ending untouched.
 */
export function cliTurnLimitVerdict(
  { stopReason, subtype }: { stopReason?: string | null; subtype?: string | null },
  _optional: Record<string, never> = {},
): typeof MAX_TOOL_TURNS_REASON | null {
  const signals = [subtype, stopReason];
  return signals.some(signal => typeof signal === 'string' && CLI_TURN_LIMIT_SIGNALS.has(signal)) ? MAX_TOOL_TURNS_REASON : null;
}
