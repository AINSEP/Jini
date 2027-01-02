/** @file How a failed program ended. */
import { readTrackerValue } from './idioms.js';

export interface ProgramOutcome {
  /** As the error holds it. Redact it before it is cut, saved or sent. */
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly signal?: string;
}

const read = (error: object, key: keyof ProgramOutcome): unknown => readTrackerValue({ read: () => Reflect.get(error, key) as unknown });

/** Read structurally, so this stays independent of whichever process runner raised the error.
 * Empty for a value that is not an error, or not a program's. */
export function programOutcome({ error }: { readonly error: unknown }): ProgramOutcome {
  if (typeof error !== 'object' || error === null) return {};
  const stderr = read(error, 'stderr');
  const exitCode = read(error, 'exitCode');
  const signal = read(error, 'signal');
  return {
    ...(typeof stderr === 'string' && stderr !== '' ? { stderr } : {}),
    ...(typeof exitCode === 'number' ? { exitCode } : {}),
    // A signal can be assigned any text, so only one shaped like a signal's name is kept.
    ...(typeof signal === 'string' && /^SIG[A-Z0-9]{1,12}$/.test(signal) ? { signal } : {}),
  };
}
