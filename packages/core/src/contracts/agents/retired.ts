/** CLI runtimes with no adapter any more. Gemini CLI was replaced by Antigravity (`agy`). */
const RETIRED_AGENT_IDS: ReadonlySet<string> = new Set(['gemini']);

/** True for a runtime id that a stale host inventory may still list but no picker should offer. */
export function isRetiredAgentId({ id }: { id: string }): boolean {
  return RETIRED_AGENT_IDS.has(id);
}
