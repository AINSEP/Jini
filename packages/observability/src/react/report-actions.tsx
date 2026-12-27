/** @file "Copy details" and, where the host names somewhere to report to, "Report a problem". The
 * person sends the report themselves or not at all. */
import { createContext, useContext, useState } from 'react';
import { issueLink, mailLink, type Report } from './report.js';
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

export function ReportActions({ context, report, useCopyHook = useCopy }: {
  context: Context; report: Report; useCopyHook?: typeof useCopy | undefined;
}) {
  const { translate } = context.slots;
  const reporting = useContext(ReportingContext) ?? {};
  const { outcome, copy } = useCopyHook(reporting.copyText ?? browserCopy);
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
  return (
    <>
      {mail === undefined ? null : <ReportPreview href={mail} channel="email" translate={translate} />}
      {issue === undefined ? null : <ReportPreview href={issue} channel="issue" translate={translate} />}
    </>
  );
}

function ReportPreview({ href, channel, translate }: {
  href: string; channel: 'email' | 'issue'; translate: (key: string) => string;
}) {
  const [preview, showPreview] = useState<string>();
  const email = channel === 'email';
  const label = email ? 'Preview email report' : 'Preview issue report';
  // Require a fresh review if the report or its destination changes while the preview is open.
  if (preview !== href) {
    return <button type="button" className="jini-obs-button" onClick={() => showPreview(href)}>{translate(label)}</button>;
  }
  const destination = new URL(href);
  const subject = destination.searchParams.get(email ? 'subject' : 'title');
  const body = destination.searchParams.get('body');
  destination.searchParams.delete(email ? 'subject' : 'title');
  destination.searchParams.delete('body');
  return (
    <section aria-label={translate(label)}>
      <p>{email ? decodeURIComponent(destination.pathname) : destination.toString()}</p>
      <pre tabIndex={0}>{subject}{'\n\n'}{body}</pre>
      <a className="jini-obs-button" href={href} target={email ? undefined : '_blank'} rel="noreferrer">
        {translate(email ? 'Open email draft' : 'Open issue draft')}
      </a>
      <button type="button" className="jini-obs-button" onClick={() => showPreview(undefined)}>{translate('Cancel')}</button>
    </section>
  );
}
