/**
 * @file When each skills error was caught. A failure is described while rendering, often from an
 * error the query cache kept, so the time is remembered against the error at its catch.
 */
const caughtAt = new WeakMap<object, string>();

/** Call from a `catch`. A later catch of the same object is a new occurrence and replaces the time. */
export function stampFailureTime({ error, now }: { error: object; now: () => Date }, _optional = {}): void {
  caughtAt.set(error, now().toISOString());
}

/** `{ time }` for an error stamped by {@link stampFailureTime}, else nothing. */
export function failureTimeField({ error }: { error: unknown }, _optional = {}): { time?: string } {
  const time = typeof error === "object" && error !== null ? caughtAt.get(error) : undefined;
  return time === undefined ? {} : { time };
}

export const systemClock = (): Date => new Date();
