/** Diagnostics must never interrupt ingestion, including when a void callback returns a promise. */
export function reportSafely<T>(report: ((failure: T) => void) | undefined, failure: T): void {
  if (!report) return;
  try {
    void Promise.resolve(report(failure)).catch(() => undefined);
  } catch {
    // Reporting a failed diagnostic through the same callback would recurse.
  }
}
