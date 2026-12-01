/** Proofs accept only strings; malformed JSON fields are left for the service to refuse. */
export function bodyText({ body, key }: { body: unknown; key: string }, _optional: Record<string, never> = {}): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === 'string' ? value : '';
}
