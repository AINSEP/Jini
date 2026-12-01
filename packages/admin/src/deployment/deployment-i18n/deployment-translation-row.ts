export function deploymentTranslationRow({ keys, label }: { keys: readonly string[]; label: string }) {
  return ({ entries }: { entries: readonly string[] }, _optional: Record<string, never> = {}): Record<string, string> => {
    if (entries.length !== keys.length) {
      throw new Error(`${label} has ${entries.length} entries; expected ${keys.length}.`);
    }
    // The length check above guarantees every index is present.
    return Object.fromEntries(keys.map((key, index) => [key, entries[index] as string]));
  };
}
