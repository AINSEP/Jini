import { CommandRefusal } from './command-errors.js';

export function isPending(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | null | undefined)?.then === 'function';
}

/** For a commit that cannot wait: a check still pending here has not passed, so it is refused. */
export function requireImmediateCheck(check: unknown) {
  if (!isPending(check)) return;
  // The refusal below is the answer. Observing the pending one keeps its rejection from going unhandled.
  check.then(undefined, () => {});
  throw new CommandRefusal('UNAVAILABLE', 'This access check is asynchronous, so it needs an asynchronous signing service and PDF library.');
}
