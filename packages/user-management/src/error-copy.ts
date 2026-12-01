/** Shared error-copy rules for Admin and React identity screens. */

/** The string `code` of a structured error, or undefined when there is none. */
export function errorCode({ error }: { error: unknown }, _optional: Record<string, never> = {}): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/** A real Error's non-empty message, else the given fallback copy. */
export function errorMessageOr<F extends string | undefined>({ error, fallback }: { error: unknown; fallback: F }, _optional: Record<string, never> = {}): string | F {
  return error instanceof Error && error.message ? error.message : fallback;
}
