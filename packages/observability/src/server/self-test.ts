/** @file A self-test of error saving: one made-up error, holding a made-up secret and email, is saved,
 * read back by its id and checked.
 *
 * @agent-note It is handed the store's own port, never the exporting one or a tracker: nothing about
 * it leaves the machine. */
import { randomBytes } from 'node:crypto';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ErrorOccurrenceRow, ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import type { ObservabilitySelfTestCheck, ObservabilitySelfTestResult } from '../self-test-result.js';

// Made up, and written as the masking rules that protect real values expect them.
const MESSAGE = 'Observability self-test error.';
const SECRET = 'jini-self-test-made-up-secret';
const EMAIL = 'self-test@example.com';

export interface ObservabilitySelfTestDependencies {
  readonly reportError: ObservabilityPort['reportError'];
  readonly readError: NonNullable<ObservabilityReader['readError']>;
}

async function save({ reportError }: ObservabilitySelfTestDependencies, errorId: string): Promise<void> {
  try {
    await reportError({
      error: new Error(`${MESSAGE} password=${SECRET} contact ${EMAIL}`),
      context: { operation: 'observability.self_test', incidentId: errorId, selfTest: true, origin: 'server' },
    });
  } catch {
    // The read below is the answer: admitting a record does not mean it was written.
  }
}

async function lookUp({ readError }: ObservabilitySelfTestDependencies, errorId: string): Promise<ErrorOccurrenceRow | null> {
  try {
    const { row } = await readError({ errorId });
    // A store that answers with another error's row has not read this one back.
    return row?.errorId === errorId ? row : null;
  } catch {
    // A store that wrote nothing has no file to read yet.
    return null;
  }
}

const check = (passed: boolean): ObservabilitySelfTestCheck => passed ? 'pass' : 'fail';

/** A pass has to prove the masking: the message text was saved and the made-up value is not in it. A
 * store that keeps no message text answers `not_checked`. */
function masked(row: ErrorOccurrenceRow | null, value: string): ObservabilitySelfTestCheck {
  if (row === null) return 'not_checked';
  const text = JSON.stringify(row);
  if (text.includes(value)) return 'fail';
  return text.includes(MESSAGE) ? 'pass' : 'not_checked';
}

/**
 * Saves the made-up error and reports what became of it.
 * @returns A result for each step; a failing store is an answer, not a throw.
 */
export async function runObservabilitySelfTest(
  required: ObservabilitySelfTestDependencies, _optional: Record<string, never> = {},
): Promise<ObservabilitySelfTestResult> {
  const errorId = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
  await save(required, errorId);
  const row = await lookUp(required, errorId);
  return {
    errorId, saved: row === null ? 'not_checked' : 'pass', readBack: check(row !== null),
    secretMasked: masked(row, SECRET),
    emailMasked: masked(row, EMAIL),
  };
}
