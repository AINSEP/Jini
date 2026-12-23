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
const SECRET = 'jini-self-test-made-up-secret';
const EMAIL = 'self-test@example.com';

export interface ObservabilitySelfTestDependencies {
  readonly reportError: ObservabilityPort['reportError'];
  readonly readError: NonNullable<ObservabilityReader['readError']>;
}

async function save({ reportError }: ObservabilitySelfTestDependencies, errorId: string): Promise<boolean> {
  try {
    return await reportError({
      error: new Error(`Observability self-test error. password=${SECRET} contact ${EMAIL}`),
      context: { operation: 'observability.self_test', incidentId: errorId, selfTest: true, origin: 'server' },
    }) !== false;
  } catch {
    return false;
  }
}

async function lookUp({ readError }: ObservabilitySelfTestDependencies, errorId: string): Promise<ErrorOccurrenceRow | null> {
  try {
    return (await readError({ errorId })).row;
  } catch {
    // A store that wrote nothing has no file to read yet.
    return null;
  }
}

const check = (passed: boolean): ObservabilitySelfTestCheck => passed ? 'pass' : 'fail';

/**
 * Saves the made-up error and reports what became of it.
 * @returns A pass or fail for each step; a failing store is an answer, not a throw.
 */
export async function runObservabilitySelfTest(
  required: ObservabilitySelfTestDependencies, _optional: Record<string, never> = {},
): Promise<ObservabilitySelfTestResult> {
  const errorId = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
  const saved = await save(required, errorId);
  const row = await lookUp(required, errorId);
  const text = JSON.stringify(row);
  return {
    errorId, saved: check(saved), readBack: check(row !== null),
    secretMasked: check(row !== null && !text.includes(SECRET)),
    emailMasked: check(row !== null && !text.includes(EMAIL)),
  };
}
