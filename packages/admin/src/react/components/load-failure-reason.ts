/** The server's text for a failed read, with its code when it has one; `fallback` for a non-Error. */
export function loadFailureReason({ error, fallback }: { error: unknown; fallback: string }, _options = {}): string {
  if (!(error instanceof Error)) return fallback;
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" && code && !error.message.includes(code) ? `${error.message} (${code})` : error.message;
}
