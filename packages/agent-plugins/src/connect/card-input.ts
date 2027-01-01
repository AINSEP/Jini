import { requireInputRecord, ToolInputError } from '@jini-ai/core';

/** Only synchronous argument checks belong here. Card owners and hooks may have already acted. */
export function readCardInput<T>(input: unknown, parse: (fields: Record<string, unknown>) => T): T {
  try {
    return parse(requireInputRecord({ input }));
  } catch (error) {
    if (!(error instanceof ToolInputError)) throw error;
    throw new ToolInputError({ message: error.message, dispatch: 'not-dispatched' }, { cause: error });
  }
}
