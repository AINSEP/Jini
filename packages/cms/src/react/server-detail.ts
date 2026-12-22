/**
 * A generic failure line followed by the server's own text and code, so a bug report can quote it.
 * Only an error that came from the server (it has a `code` or an HTTP `status`) adds anything; a raw
 * exception keeps the plain line.
 */
export function withServerDetail({ line, error }: { line: string; error: unknown }, _options: Record<string, never> = {}): string {
  if (!(error instanceof Error)) return line;
  const { code, status } = error as Error & { code?: unknown; status?: unknown };
  const label = typeof code === "string" && code ? code : typeof status === "number" && status > 0 ? String(status) : "";
  if (!label) return line;
  return error.message ? `${line} ${error.message} (${label})` : `${line} (${label})`;
}
