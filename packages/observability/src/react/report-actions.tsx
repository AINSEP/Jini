/** @file "Copy details" and, where the host names somewhere to report to, "Report a problem". The
 * person sends the report themselves or not at all. */
import { createContext, useContext, useState } from 'react';
import type { FailingName } from './failure-why.js';
import { issueLink, mailLink, reportOf, type Report } from './report.js';
import type { Context } from './row-list.js';

export interface Reporting {
  /** An address a problem can be mailed to. */
  readonly email?: string | undefined;
  /** The page where a new issue is written, which takes `title` and `body` in its address. */
  readonly issueUrl?: string | undefined;
  /** How text reaches the clipboard, where the browser's own way does not work. */
  readonly copyText?: ((text: string) => Promise<void>) | undefined;
}

export const ReportingContext = createContext<Reporting | undefined>(undefined);

const browserCopy = async (text: string) => navigator.clipboard.writeText(text);

function useCopy(write: (text: string) => Promise<void>) {
  const [outcome, setOutcome] = useState<'copied' | 'refused'>();
  const copy = (text: string) => {
    void write(text).then(() => setOutcome('copied'), () => setOutcome('refused'));
  };
  return { outcome, copy };
}

const OUTCOMES = { copied: 'Copied', refused: 'Copying did not work. Select the text below and copy it.' };

export function ReportActions({ context, subject, useCopyHook = useCopy }: {
  context: Context; subject: FailingName; useCopyHook?: typeof useCopy | undefined;
}) {
  const { translate } = context.slots;
  const reporting = useContext(ReportingContext) ?? {};
  const { outcome, copy } = useCopyHook(reporting.copyText ?? browserCopy);
  const report = reportOf({ subject, appVersion: context.scope.appVersion, translate });
  const text = `${report.title}\n\n${report.body}`;
  return (
    <div className="jini-obs-report">
      <button type="button" className="jini-obs-button" onClick={() => copy(text)}>{translate('Copy details')}</button>
      <ReportLinks reporting={reporting} report={report} translate={translate} />
      <p role="status" className="jini-obs-note">{outcome === undefined ? '' : translate(OUTCOMES[outcome])}</p>
      {outcome === 'refused' ? <pre tabIndex={0}>{text}</pre> : null}
    </div>
  );
}

function ReportLinks({ reporting, report, translate }: { reporting: Reporting; report: Report; translate: (key: string) => string }) {
  const mail = reporting.email ? mailLink({ to: reporting.email, report }) : undefined;
  const issue = reporting.issueUrl ? issueLink({ url: reporting.issueUrl, report }) : undefined;
  const both = mail !== undefined && issue !== undefined;
  return (
    <>
      {mail === undefined ? null : (
        <a className="jini-obs-button" href={mail}>{translate(both ? 'Report a problem by email' : 'Report a problem')}</a>
      )}
      {issue === undefined ? null : (
        <a className="jini-obs-button" href={issue} target="_blank" rel="noreferrer">
          {translate(both ? 'Report a problem on the issue page' : 'Report a problem')}
        </a>
      )}
    </>
  );
}
