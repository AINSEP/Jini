/** @file The error text a record carries: only while the app saves it, and masked by the function the
 * saved copy goes through, with the same home folder and secrets. */
import { redactThrownText, type RedactedThrownText } from '@jini-ai/core/redaction';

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
