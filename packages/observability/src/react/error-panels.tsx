/** @file An error table, the stored errors of the group opened from it, each with its stack, and one
 * error found by its id. */
import { useContext, useState, type FormEvent } from 'react';
import type { ErrorGroupRow, ErrorOccurrenceRow, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { place, titleOf } from './columns.js';
import { DetailView, Drill } from './drill.js';
import { LogsToggle } from './error-logs.js';
import { ErrorTitleContext, errorName } from './error-title.js';
import { OneLineNames } from './kit.js';
import { formatTime, type ColumnSpec } from './model.js';
import { ReportActions } from './report-actions.js';
import { errorReportOf } from './report.js';
import { Failure, RowList, timeQuery, type Context, type ListText } from './row-list.js';
import { StepsToggle } from './trace-steps.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const LISTED = 20;

export function ErrorList({ context, state, specs, text, dropRepeated }: {
  context: Context;
  state: ReadState<ObservabilityRows<ErrorGroupRow>>;
  specs: readonly ColumnSpec<ErrorGroupRow>[];
  text: ListText;
  dropRepeated?: boolean | undefined;
}) {
  return (
    <Drill<ErrorGroupRow>
      list={open => (
        <OneLineNames.Provider value>
          <RowList state={state} context={context} specs={specs} rowKey={row => row.groupId} text={text} dropRepeated={dropRepeated}
            {...(context.data.readErrorOccurrences === undefined ? {} : { onOpenRow: open })} />
        </OneLineNames.Provider>
      )}
      detail={(group, close) => <Occurrences key={group.groupId} context={context} group={group} close={close} />}
    />
  );
}

function Occurrences({ context, group, close, useReadHook = useRead }: ReadHooked & { context: Context; group: ErrorGroupRow; close: () => void }) {
  const { translate } = context.slots;
  const errorTitle = useContext(ErrorTitleContext);
  const state = useReadHook(
    () => context.data.readErrorOccurrences!({ ...timeQuery(context.scope), limit: LISTED, groupId: group.groupId }),
    context.scope,
  );
  return (
    <DetailView back="Back to errors" title={titleOf(errorName(group.type, errorTitle), group.message)}
      raw={titleOf(group.type, group.message)} note={place(group.location)} close={close}
      translate={translate}>
      <OccurrenceList state={state} context={context} group={group} />
    </DetailView>
  );
}

function OccurrenceList({ state, context, group }: {
  state: ReadState<ObservabilityRows<ErrorOccurrenceRow>>; context: Context; group: ErrorGroupRow;
}) {
  const { translate } = context.slots;
  const { value, error, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const latest = value.rows[0];
  if (latest === undefined) return <p className="jini-obs-empty">{translate('This error did not happen in this time range.')}</p>;
  return (
    <>
      <ReportActions context={context} report={errorReportOf({ group, latest, appVersion: context.scope.appVersion, translate })} />
      {value.rows.map((row, index) => <Occurrence key={row.errorId} row={row} context={context} open={index === 0} said={group.message} />)}
      {value.truncated ? <p className="jini-obs-status">{translate('There are more rows than are shown here.')}</p> : null}
    </>
  );
}

/** The stack without the message the heading already says, when its first line says it. */
function unsaid(stack: string, said: string | null): string {
  const at = said ? stack.indexOf(said) : -1;
  if (at < 0 || stack.slice(0, at).includes('\n')) return stack;
  return stack.slice(at + said!.length).replace(/^\s*\n/, '');
}

/** Left out where the heading above or the stack below already says it. */
function ownMessage({ message, stack }: ErrorOccurrenceRow, said: string | null): string | null {
  return message === said || (message !== null && stack?.includes(message) === true) ? null : message;
}

function Stack({ stack, said, translate }: { stack: string | null; said: string | null; translate: (key: string) => string }) {
  if (stack === null) return <p>{translate('No stack was stored.')}</p>;
  const rest = unsaid(stack, said);
  return rest === '' ? null : <pre tabIndex={0}>{rest}</pre>;
}

/** `said` is the message the heading above already shows. */
function Occurrence({ row, context, open, said = null }: {
  row: ErrorOccurrenceRow; context: Context; open: boolean; said?: string | null;
}) {
  const { translate } = context.slots;
  // A stack usually opens with the message; saying it twice helps nobody.
  const message = ownMessage(row, said);
  return (
    <details className="jini-obs-occurrence" open={open}>
      <summary>
        <span>{formatTime({ at: row.at, locale: context.locale })}</span>
        {row.appVersion === null ? null : <span>{`${translate('Version')} ${row.appVersion}`}</span>}
      </summary>
      {message === null ? null : <p>{message}</p>}
      <Stack stack={row.stack} said={said} translate={translate} />
      <Facts row={row} translate={translate} />
      {row.details ? <pre tabIndex={0}>{row.details}</pre> : null}
      <StepsToggle context={context} traceId={row.traceId} />
      <LogsToggle context={context} row={row} />
    </details>
  );
}

function Facts({ row, translate }: { row: ErrorOccurrenceRow; translate: (key: string) => string }) {
  return (
    <dl>
      <dt>{translate('Operation')}</dt><dd>{row.operation}</dd>
      {row.code ? <><dt>{translate('Code')}</dt><dd>{row.code}</dd></> : null}
      {row.traceId === null ? null : <><dt>{translate('Trace id')}</dt><dd>{row.traceId}</dd></>}
      <dt>{translate('Error id')}</dt><dd>{row.errorId}</dd>
    </dl>
  );
}

const EXPIRED = 'This error was removed by the age or size limit.';
/** Not "never saved": the store cannot tell that apart from an error it no longer holds. */
const UNKNOWN = 'No error is stored under this id. It may never have been saved, or it may have been removed.';

export function FindError(context: Context) {
  const { translate } = context.slots;
  const [typed, setTyped] = useState('');
  const [errorId, setErrorId] = useState('');
  const find = (event: FormEvent) => {
    event.preventDefault();
    setErrorId(typed.trim());
  };
  return (
    <>
      <form className="jini-obs-filters" onSubmit={find}>
        <input type="search" className="jini-obs-id" aria-label={translate('Error id')} placeholder={translate('Error id')} value={typed}
          onChange={event => setTyped(event.target.value)} />
        <button type="submit" className="jini-obs-button jini-obs-button--primary">{translate('Find')}</button>
      </form>
      {errorId === '' ? null : <Found key={errorId} context={context} errorId={errorId} />}
    </>
  );
}

function Found({ context, errorId, useReadHook = useRead }: ReadHooked & { context: Context; errorId: string }) {
  const { translate } = context.slots;
  const { value, error, retry } = useReadHook(() => context.data.readError!({ errorId }), context.scope);
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  if (value.row !== null) return <Occurrence row={value.row} context={context} open />;
  return <p role="status" className="jini-obs-empty">{translate(value.outcome === 'expired' ? EXPIRED : UNKNOWN)}</p>;
}
