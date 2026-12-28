import type { Translate } from "@jini-ai/core/text";
import type { ExportWarning } from "@jini-ai/core/contracts/site/export-run";
import { ExportWarnings } from "./ExportWarnings.js";
import { agentHandle } from "@jini-ai/core/agent-handles";

/**
 * @file A static publish run's terminal detail, shared by the Deployment Static Site tab and the
 * Sites Export tab's Publish list (one copy, so both read a settled run the same way).
 */

export interface PublishRunResultProps {
  readonly classes: { readonly success: string; readonly error: string };
  run: {
    status: 'idle' | 'running' | 'completed' | 'errored';
    result?: { readonly notes?: readonly string[] } & (
      | { ok: true; url: string; formsWarning?: { message: string }; consentWarning?: string; warnings?: readonly ExportWarning[] }
      | { ok: 'partial'; url?: string; message: string; consentWarning?: string; warnings?: readonly ExportWarning[] }
      | { ok: false; message: string }
    );
    error?: string;
  };
  publishedLabel: string;
  linkLabel: string;
  /** The result link's agent handle — unique per screen that shows a run. */
  linkHandle: string;
  t?: Translate | undefined;
}

/** A publish run's completed/errored detail — the live URL on success, or the failure message. */
export function PublishRunResult({ run, publishedLabel, linkLabel, linkHandle, classes, t = text => text }: PublishRunResultProps) {
  if (run.status !== "completed" && run.status !== "errored") return null;
  // `result` can be present at EITHER terminal status — `publish-site.ts`'s own trigger route maps
  // ANY `publishStaticSite` outcome with `ok: false` (bad config, no credential, a rejected provider
  // call) to `status: "errored"`, not `"completed"`; only a route-level exception the route itself
  // never expected (no `result` at all) falls back to the bare `run.error` string. Checking `result`
  // FIRST regardless of `status` is what a naive `status === "errored" -> run.error` branch gets
  // wrong — verified live against a real triggered publish with no credential configured, which
  // settles to `status: "errored"` with a full `result.message`, not an empty `run.error`.
  const { result, error } = run;
  const notes = result?.notes?.join(" ");
  const detail = result?.ok === true
    ? <PublishSuccess {...{ result, publishedLabel, linkLabel, linkHandle, classes, t }} />
    : <PublishProblem outcome={result} error={error} className={classes.error} />;
  return <>{detail}<PartialWarnings result={result} t={t} />{notes ? <p className="save-warning">{notes}</p> : null}</>;
}

/** An uploaded-but-not-reachable publish carries the same warnings as a live one. */
function PartialWarnings({ result, t }: { result: PublishRunResultProps['run']['result']; t: Translate }) {
  return result?.ok === "partial"
    ? <ExportWarnings consentWarning={result.consentWarning} warnings={result.warnings} t={t} /> : null;
}

function PublishProblem({ outcome, error, className }: {
  outcome: { message: string } | undefined; error: string | undefined; className: string;
}) {
  const message = outcome ? outcome.message : error;
  // A structured failure still announces an alert when its message is empty.
  return outcome || message ? <p className={className} role="alert">{message}</p> : null;
}

function PublishSuccess({ result, publishedLabel, linkLabel, linkHandle, classes, t }:
  Pick<PublishRunResultProps, 'publishedLabel' | 'linkLabel' | 'linkHandle' | 'classes'>
  & { result: Extract<NonNullable<PublishRunResultProps['run']['result']>, { ok: true }>; t: Translate }) {
  const { consentWarning, warnings, formsWarning } = result;
  const warning = formsWarning?.message;
  const link = (
    <p className={classes.success}>
      {publishedLabel}{" "}
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        translate="no"
        {...agentHandle({ handle: linkHandle }, { role: "link", label: linkLabel })}
      >
        {result.url}
      </a>
    </p>
  );
  // The publish succeeded; the warning sits under the link, styled as something to act on.
  return <>
    {link}
    <ExportWarnings consentWarning={consentWarning} warnings={warnings} t={t} />
    {warning ? <p className={classes.error} role="alert">{warning}</p> : null}
  </>;
}
