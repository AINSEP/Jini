/** @file Why one name fails: how often, when it last did, whether it still does and what was stored
 * about it. All of it comes with the row, so opening it asks nothing. */
import type { FailureFacts, FailureReason } from '@jini-ai/core/contracts/observability';
import { formatTime } from './model.js';
import { ReportActions } from './report-actions.js';
import { failureCount, reportOf } from './report.js';
import type { Context } from './row-list.js';

/** One name that had failures, as every list that counts them knows it. */
export interface FailingName {
  readonly name: string;
  readonly kind: string;
  readonly runs?: number;
  readonly failed: number;
  readonly failure: Partial<FailureFacts>;
}

const STILL = 'Still happening: the latest one failed.';
const RECOVERED = 'Not happening now: one succeeded after the last failure.';

export function FailureWhy({ context, subject }: { context: Context; subject: FailingName }) {
  const { translate } = context.slots;
  const { failed, failure } = subject;
  const { lastFailedAt, stillFailing, reasons = [] } = failure;
  return (
    <div className="jini-obs-why">
      {stillFailing === undefined ? null : <p className={stillFailing ? 'jini-obs-still' : 'jini-obs-recovered'}>{translate(stillFailing ? STILL : RECOVERED)}</p>}
      <dl className="jini-obs-facts">
        <div><dt>{translate('Failed')}</dt><dd>{failureCount(subject, translate)}</dd></div>
        {lastFailedAt === undefined ? null : <div><dt>{translate('Last failed')}</dt><dd>{formatTime({ at: lastFailedAt, locale: context.locale })}</dd></div>}
        {failure.appVersion === undefined ? null : <div><dt>{translate('Version')}</dt><dd>{failure.appVersion}</dd></div>}
      </dl>
      <Reasons context={context} failed={failed} reasons={reasons} />
      <ReportActions context={context} report={reportOf({ subject, appVersion: context.scope.appVersion, translate })} />
    </div>
  );
}

function Reasons({ context, failed, reasons }: { context: Context; failed: number; reasons: readonly FailureReason[] }) {
  const { translate } = context.slots;
  if (reasons.length === 0) return <p className="jini-obs-note">{translate('Nothing recorded says why it failed.')}</p>;
  const others = failed - reasons.reduce((sum, reason) => sum + reason.count, 0);
  return (
    <>
      <h4 className="jini-obs-heading">{translate('Why it failed')}</h4>
      {reasons.map(reason => <Reason key={reason.text} context={context} reason={reason} />)}
      {others > 0 ? <p className="jini-obs-note">{`${translate('Failures with another reason or none stored')}: ${others}`}</p> : null}
    </>
  );
}

function Reason({ context, reason }: { context: Context; reason: FailureReason }) {
  const { translate } = context.slots;
  return (
    <div className="jini-obs-occurrence">
      <p>{reason.text}</p>
      <p className="jini-obs-note">
        {`${translate('Times')}: ${reason.count}, ${translate('last')} ${formatTime({ at: reason.lastAt, locale: context.locale })}`}
      </p>
      {reason.stack === undefined ? null : (
        <details>
          <summary>{translate('Stack')}</summary>
          <pre tabIndex={0}>{reason.stack}</pre>
        </details>
      )}
    </div>
  );
}
