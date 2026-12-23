import type { RunAgentPayload } from '@jini-ai/protocol';

/** Argv spellings of the model and effort: plain flags, or the `-c key="value"` pairs of a config-override CLI. */
const MODEL_KEYS = { flags: ['--model'], config: 'model' };
const EFFORT_KEYS = { flags: ['--effort', '--thinking'], config: 'model_reasoning_effort' };

type NotApplied = NonNullable<Extract<RunAgentPayload, { type: 'live_chat_status' }>['notApplied']>[number];

const SETTINGS = {
  model: { label: 'model', code: 'LIVE_CHAT_MODEL_NOT_APPLIED' },
  effort: { label: 'reasoning effort', code: 'LIVE_CHAT_EFFORT_NOT_APPLIED' },
} as const;

function launchValue({ args, keys }: { args: readonly string[]; keys: typeof MODEL_KEYS }): string | undefined {
  const flag = args.findIndex(arg => keys.flags.includes(arg));
  if (flag >= 0) return args[flag + 1];
  const prefix = keys.config + '=';
  const pair = args.find((arg, index) => args[index - 1] === '-c' && arg.startsWith(prefix));
  return pair?.slice(prefix.length).replace(/^"(.*)"$/, '$1');
}

/** The model also travels as an agent mode on a CLI with no `--model` flag. Matching the requested
 * value keeps an unrelated `--mode` (an output protocol) from reading as a model. */
function launchModel({ args, requested }: { args: readonly string[]; requested: string | undefined }): string | undefined {
  const mode = args.findIndex((arg, index) => arg === '--mode' && args[index + 1] === requested);
  return launchValue({ args, keys: MODEL_KEYS }) ?? (mode < 0 ? undefined : requested);
}

function notApplied({ setting, requested, running }: {
  setting: keyof typeof SETTINGS; requested: string | undefined; running: string | undefined;
}): NotApplied[] {
  // 'default' asks for the runtime's own choice, so there is nothing it could fail to apply.
  if (!requested || requested === 'default' || requested === running) return [];
  const { label, code } = SETTINGS[setting];
  const outcome = running ? `The process runs "${running}" instead.` : 'The launch command cannot carry it, so the CLI uses its own setting.';
  return [{ setting, code, reason: `The requested ${label} "${requested}" is not applied to this live chat. ${outcome}` }];
}

/** What a live launch really runs with. The launch argv wins, since a runtime may fill in its own
 * default there. Runtimes that select over their protocol (`fromArgv: false`) fall back to the run's
 * resolved selection; for the others a value missing from argv was not applied, and says so. */
export function effectiveLaunchSelection({ args, model, reasoning }: {
  args: readonly string[]; model: string | undefined; reasoning: string | undefined;
}, { fromArgv = false }: { fromArgv?: boolean } = {}): { model?: string; effort?: string; notApplied?: NotApplied[] } {
  const carried = { model: launchModel({ args, requested: model }), effort: launchValue({ args, keys: EFFORT_KEYS }) };
  const fallback = fromArgv ? {} : { model, effort: reasoning };
  const selected = carried.model ?? fallback.model;
  const effort = carried.effort ?? fallback.effort;
  const dropped = fromArgv ? [
    ...notApplied({ setting: 'model', requested: model, running: selected }),
    ...notApplied({ setting: 'effort', requested: reasoning, running: effort }),
  ] : [];
  return { ...(selected ? { model: selected } : {}), ...(effort ? { effort } : {}), ...(dropped.length ? { notApplied: dropped } : {}) };
}
