import { type Translate } from '@jini-ai/core/text';

import { errorCode, errorMessageOr } from '../error-copy.js';

/** Error codes are data, so any host transport can supply them without a shared error class. */
export function describeIdentityError(
  { error, fallback, translate }: { error: unknown; fallback: string; translate: Translate },
  { messages = {} }: { messages?: Readonly<Record<string, string>> } = {},
): string {
  const code = errorCode({ error });
  if (code === "VALIDATION_ERROR") return errorMessageOr({ error, fallback: undefined }) ?? translate("Please correct the highlighted fields.");
  const message = code === undefined ? undefined : messages[code];
  if (message) return translate(message);
  return errorMessageOr({ error, fallback: undefined }) ?? fallback;
}
