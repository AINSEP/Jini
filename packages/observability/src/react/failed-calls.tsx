/** @file The failed tool calls of one run: what was called, what it was given and what it said. */
import type { TraceSpans } from '@jini-ai/core/contracts/observability';
import { Failure, type Context } from './row-list.js';
import type { ReadState } from './use-read.js';

export function FailedCalls({ context, state, inline = false }: { context: Context; state: ReadState<TraceSpans>; inline?: boolean }) {
  const { translate } = context.slots;
  const { value, error, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  return <Calls context={context} value={value} inline={inline} />;
}

function Calls({ context, value, inline }: { context: Context; value: TraceSpans; inline: boolean }) {
  const { translate } = context.slots;
  const failed = value.failedCalls ?? value.spans.filter(span => span.kind === 'tool_call' && span.failed);
  if (failed.length === 0 && value.truncated) {
    return <p className="jini-obs-status">{translate('No failed tool calls were found in the steps shown.')}</p>;
  }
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
      {inline && value.truncated ? <p className="jini-obs-status">{translate('There are more steps than are shown here.')}</p> : null}
    </>
  );
}
