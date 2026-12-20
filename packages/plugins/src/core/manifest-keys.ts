/** Collect missing required manifest keys in declaration order. */
export function collectManifestKeyErrors<ErrorType>(
  { raw, requiredKeys, malformed }: { raw: Readonly<Record<string, unknown>>; requiredKeys: readonly string[]; malformed: (message: string) => ErrorType },
  _optional: Record<string, never> = {},
): ErrorType[] {
  const errors: ErrorType[] = [];
  for (const key of requiredKeys) {
    if (raw[key] === undefined) {
      errors.push(malformed(`missing required manifest field '${key}'`));
    }
  }
  return errors;
}
