import type { Translate } from "@jini-ai/core/text";
import type { ExportWarning } from "@jini-ai/core/contracts/site/export-run";

/** The warnings an export or publish carries, shared by both result cards. All are host copy. */
export function ExportWarnings({ consentWarning, warnings, t }: {
  consentWarning: string | undefined; warnings: readonly ExportWarning[] | undefined; t: Translate;
}) {
  return <>
    {consentWarning ? <p className="save-warning">{t(consentWarning)}</p> : null}
    {warnings?.map(warning => (
      <p className="save-warning" key={JSON.stringify([warning.code, warning.message])}>
        {t(warning.message)}
        {warning.paths?.length ? <> <code translate="no">{warning.paths.join(", ")}</code></> : null}
      </p>
    ))}
  </>;
}
