import { type Translate } from '@jini-ai/core/text';

/** The string `code` of a structured error, or undefined when there is none. */
function errorCode({ error }: { error: unknown }, _optional: Record<string, never> = {}): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/** A real Error's non-empty message, else the given fallback copy. */
function errorMessageOr<F extends string | undefined>({ error, fallback }: { error: unknown; fallback: F }, _optional: Record<string, never> = {}): string | F {
  return error instanceof Error && error.message ? error.message : fallback;
}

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
