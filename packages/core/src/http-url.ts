/** Internal HTTP(S) parsing shared by origin validation; invalid input never grants trust. */
export function parseHttpUrl({ value }: { value: string }): URL | undefined {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined;
  } catch { return undefined; }
}

/** Exact equality rejects paths, credentials, default-port spellings and parser-normalized syntax. */
export function parseExactOrigin({ value }: { value: string }): URL | undefined {
  const parsed = parseHttpUrl({ value });
  return parsed?.origin === value ? parsed : undefined;
}
