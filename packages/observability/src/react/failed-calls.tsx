/** @file The failed tool calls of one run: what was called, what it was given and what it said. */
import type { TraceSpans } from '@jini-ai/core/contracts/observability';
import { Failure, type Context } from './row-list.js';
import { TRACE_STEPS } from './trace-steps.js';
import { useRead, type ReadHooked } from './use-read.js';

export function FailedCalls({ context, traceId, useReadHook = useRead }: ReadHooked & { context: Context; traceId: string }) {
  const { translate } = context.slots;
  const { value, error, retry } = useReadHook<TraceSpans>(
    () => context.data.readTraceSpans!({ traceId, limit: TRACE_STEPS }), context.scope);
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const failed = value.spans.filter(span => span.kind === 'tool_call' && span.failed);
  if (failed.length === 0) return <p className="jini-obs-note">{translate('No failed tool calls were stored for this trace.')}</p>;
  return (
    <>
      <ul className="jini-obs-calls">
        {failed.map(span => (
          <li key={span.spanId}>
            <strong>{span.name}</strong>
            <dl>
              <dt>{translate('Input')}</dt>
              <dd>{span.input === undefined ? translate('not recorded') : <pre>{span.input}</pre>}</dd>
              <dt>{translate('Error message')}</dt>
              <dd>{span.reason ?? translate('not recorded')}</dd>
            </dl>
          </li>
        ))}
      </ul>
      {value.truncated ? <p className="jini-obs-status">{translate('There are more steps than are shown here.')}</p> : null}
    </>
  );
}
