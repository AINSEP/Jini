/** Argv spellings of the model and effort: plain flags, or the `-c key="value"` pairs of a config-override CLI. */
const MODEL_KEYS = { flags: ['--model'], config: 'model' };
const EFFORT_KEYS = { flags: ['--effort', '--thinking'], config: 'model_reasoning_effort' };

function launchValue({ args, keys }: { args: readonly string[]; keys: typeof MODEL_KEYS }): string | undefined {
  const flag = args.findIndex(arg => keys.flags.includes(arg));
  if (flag >= 0) return args[flag + 1];
  const prefix = keys.config + '=';
  const pair = args.find((arg, index) => args[index - 1] === '-c' && arg.startsWith(prefix));
  return pair?.slice(prefix.length).replace(/^"(.*)"$/, '$1');
}

/** What a live launch really runs with. The launch argv wins, since a runtime may fill in its own
 * default there. Runtimes that select over RPC fall back to the run's resolved selection. */
export function effectiveLaunchSelection({ args, model, reasoning }: {
  args: readonly string[]; model: string | undefined; reasoning: string | undefined;
}): { model?: string; effort?: string } {
  const selected = launchValue({ args, keys: MODEL_KEYS }) ?? model;
  const effort = launchValue({ args, keys: EFFORT_KEYS }) ?? reasoning;
  return { ...(selected ? { model: selected } : {}), ...(effort ? { effort } : {}) };
}
