import { canonicalJson } from '@jini-ai/core/records';

type Preparation = 'ready' | 'stale' | 'review' | 'unavailable';

interface WatchSubmit {
  /** The actual control instance. A later mount can reuse the same handle. */
  readonly identity: object;
  readonly readInput: () => Readonly<Record<string, unknown>> | null;
  readonly submit: () => void;
}

/** Binding for an already open screen whose final control owns the action. */
export interface WatchBinding {
  readonly submitHandle: string;
  readonly resolveSubmit: (required: { handle: string }) => WatchSubmit | undefined;
  /** Read or present the action. Applying it belongs to the final control's normal handler. */
  readonly prepare: (required: { input: Readonly<Record<string, unknown>>; signal: AbortSignal }) => Promise<Preparation>;
}

export type WatchedActionOutcome = 'submitted' | 'stale' | 'review' | 'interrupted' | 'unavailable' | 'outcome-unknown';

function matchingSubmit({ binding, expected }: { binding: WatchBinding; expected: string }): WatchSubmit | undefined {
  const submit = binding.resolveSubmit({ handle: binding.submitHandle });
  const actual = submit?.readInput();
  return canonicalJson({ value: actual ?? null }) === expected ? submit : undefined;
}

async function waitForPreparation(
  { binding, input, signal }: Parameters<typeof runWatchedAction>[0],
): Promise<Preparation | 'interrupted'> {
  let interrupt!: () => void;
  const interrupted = new Promise<'interrupted'>(resolve => { interrupt = () => resolve('interrupted'); });
  signal.addEventListener('abort', interrupt, { once: true });
  try {
    if (signal.aborted) return 'interrupted';
    return await Promise.race([interrupted, binding.prepare({ input, signal })]);
  } finally {
    signal.removeEventListener('abort', interrupt);
  }
}

function submitAction({ submit }: { submit: WatchSubmit }): WatchedActionOutcome {
  try {
    submit.submit();
    return 'submitted';
  } catch {
    // The action may already have reached its handler. The runner has no receipt to reconcile it.
    return 'outcome-unknown';
  }
}

/** Prepare a single action, then activate the same live control only if its serialized intent still matches. */
export async function runWatchedAction(
  { binding, input, signal }: { binding: WatchBinding; input: Readonly<Record<string, unknown>>; signal: AbortSignal },
): Promise<WatchedActionOutcome> {
  if (signal.aborted) return 'interrupted';
  try {
    const expected = canonicalJson({ value: input });
    const initial = matchingSubmit({ binding, expected });
    if (!initial) return 'stale';
    const preparation = await waitForPreparation({ binding, input, signal });
    if (signal.aborted) return 'interrupted';
    if (preparation !== 'ready') return preparation;
    const current = matchingSubmit({ binding, expected });
    // No asynchronous step can intervene between checking the current control and activating it.
    if (!current || current.identity !== initial.identity) return 'stale';
    return signal.aborted ? 'interrupted' : submitAction({ submit: current });
  } catch {
    return signal.aborted ? 'interrupted' : 'unavailable';
  }
}
