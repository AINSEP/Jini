export function asString({ value }: { value: unknown }, { fallback = '' }: { fallback?: string | undefined } = {}): string {
  return typeof value === 'string' ? value : fallback;
}

export function asOptionalString({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
