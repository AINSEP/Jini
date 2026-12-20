import { z } from 'zod';

export const noteQuery = z.strictObject({ query: z.string().trim().max(240) });

export function ftsTerms({ query }: { query: string }) {
  return (query.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map((word) => `"${word}"*`).join(' AND ');
}

