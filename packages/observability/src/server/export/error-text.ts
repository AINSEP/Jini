/** @file The error text a record carries: only while the app saves it, and masked by the function the
 * saved copy goes through, with the same home folder and secrets. Its group id is read with the same
 * settings too, so that a saved error and its exported copy have one. */
import { createHash } from 'node:crypto';
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability-module';
import { errorGroup, errorGroupFacts, type GroupFacts, type ReportedError } from '@jini-ai/core/errors/group';
import { discloseEvidence } from '../../content-policy.js';
import { redactThrownText, thrownMessages, type RedactedThrownText } from '@jini-ai/core/redaction';

export interface ExportErrorText {
  /** `false` while the app saves no error text; none of it is then sent. */
  readonly saved: () => boolean;
  readonly homeDir?: string | undefined;
  readonly exactSecrets: readonly string[];
  readonly appRoot?: string | undefined;
  readonly minifiedOrigins?: readonly ErrorOrigin[] | undefined;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

export function groupIdOf(facts: GroupFacts): string {
  return errorGroup(facts, { sha256Hex }).groupId;
}

/** The group the saved copy of a reported error is listed under. It needs no saved error text. */
export function exportedGroupId(text: ExportErrorText, { error, operation, code, origin, label, exactSecrets = [] }: ReportedError & {
  readonly exactSecrets?: readonly string[] | undefined;
}): string {
  return groupIdOf(errorGroupFacts({ error, operation, code, origin, label }, { ...text, exactSecrets: [...text.exactSecrets, ...exactSecrets] }));
}

export function exportedThrownText(text: ExportErrorText, { error, exactSecrets = [] }: {
  readonly error: unknown;
  /** Secrets named with this one report. */
  readonly exactSecrets?: readonly string[] | undefined;
}): RedactedThrownText {
  return discloseEvidence(text.saved() ? 'diagnostic' : 'local-content', () =>
    redactThrownText({ error }, { homeDir: text.homeDir, exactSecrets: [...text.exactSecrets, ...exactSecrets] }),
  ) ?? { message: null, stack: null };
}

/** A failed span's message and its causes', under the same rules. A span has no stack to carry them.
 * The recorder's bare labels are not messages. `error` is the text itself, or an object holding it. */
export function spanErrorMessage(text: ExportErrorText, { error }: { readonly error: unknown }): { errorMessage?: string } {
  if (error === undefined || error === null) return {};
  const said = thrownMessages({ error });
  if (said === null || said === 'model_error' || said === 'run_error') return {};
  const { message } = exportedThrownText(text, { error: said });
  return message === null ? {} : { errorMessage: message };
}
