/** @file The error text a record carries: only while the app saves it, and masked by the function the
 * saved copy goes through, with the same home folder and secrets. */
import { redactThrownText, thrownMessages, type RedactedThrownText } from '@jini-ai/core/redaction';

export interface ExportErrorText {
  /** `false` while the app saves no error text; none of it is then sent. */
  readonly saved: () => boolean;
  readonly homeDir?: string | undefined;
  readonly exactSecrets: readonly string[];
}

export function exportedThrownText(text: ExportErrorText, { error, exactSecrets = [] }: {
  readonly error: unknown;
  /** Secrets named with this one report. */
  readonly exactSecrets?: readonly string[] | undefined;
}): RedactedThrownText {
  if (!text.saved()) return { message: null, stack: null };
  return redactThrownText({ error }, { homeDir: text.homeDir, exactSecrets: [...text.exactSecrets, ...exactSecrets] });
}

/** A failed span's message and its causes', under the same rules. A span has no stack to carry them.
 * The recorder's bare labels are not messages. */
export function spanErrorMessage(text: ExportErrorText, { error }: { readonly error: unknown }): { errorMessage?: string } {
  if (error === undefined || error === null || error === 'model_error' || error === 'run_error') return {};
  const { message } = exportedThrownText(text, { error: thrownMessages({ error }) });
  return message === null ? {} : { errorMessage: message };
}
