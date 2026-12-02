/** The list screen's two independent notices — a fetch/action error, and malformed widget records
 *  the server could not read — pulled out of `WidgetsLibrary`'s own render body as a top-level
 *  component under the tightened ≤9/≤9 pass. */
export function WidgetsLibraryNotices({
  error,
  skippedCount,
  skippedIds,
  t,
}: {
  error: string | null;
  skippedCount: number;
  skippedIds: string[];
  t: (key: string) => string;
}) {
  return (
    <>
      {error ? <div className="notice error">{error}</div> : null}
      {skippedCount > 0 ? (
        <div className="notice">
          {skippedCount === 1
            ? t("1 widget record in this workspace could not be read.")
            : t("{n} widget records in this workspace could not be read.").replace("{n}", String(skippedCount))}
          {skippedIds.length > 0 ? (
            <details>
              <summary>{t("Show ids")}</summary>
              <ul>{skippedIds.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

