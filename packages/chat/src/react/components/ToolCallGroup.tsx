import { useState, type ReactNode } from 'react';
import { toolRowsForDisplay, isFailedToolRow, type ToolDisplayRow } from '../tool-call-display.js';
import { humanizeToolName } from '../../core/index.js';
import { useToolCallGroup } from './ToolCallGroup.hooks.js';
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';

/** Hooks ToolCallGroup calls; defaults to the real ones, a test hands in fakes. */
export const defaultToolCallGroupHooks = { useToolCallGroup, useT };
type ToolCallGroupHooks = typeof defaultToolCallGroupHooks;

/**
 * One turn's tool cards folded into a single line ("Used 3 tools ▸") that opens on click — the
 * `toolCallDisplay: 'collapsed'` layout, or the compact failure notice in 'hidden'. The disclosure
 * state lives in `useToolCallGroup`; copy uses the host's translator.
 */
export function ToolCallGroup<Row extends ToolDisplayRow>({ rows, renderRow, failureOnly = false, hooks = defaultToolCallGroupHooks }: {
  rows: readonly Row[];
  failureOnly?: boolean;
  renderRow: (row: Row) => ReactNode;
} & { hooks?: ToolCallGroupHooks | undefined }): ReactNode {
  const group = hooks.useToolCallGroup({ rows });
  const t = hooks.useT();
  return (
    <div className="jini-tool-group" data-failed={group.failed ? 'true' : undefined}>
      {failureOnly ? <span className="jini-tool-group__label">{t('A step failed')} </span> : null}
      <ToolGroupToggle group={group} failureOnly={failureOnly} t={t} />
      {group.open ? <GroupRows groups={toolRowsForDisplay({ rows, mode: 'collapsed' }, { groupConsecutive: true })} renderRow={renderRow} t={t} /> : null}
    </div>
  );
}

/** How many rows an opened group shows before the rest wait behind "Show {count} more". */
const GROUP_ROW_LIMIT = 10;

/** The opened group's rows. A long turn can make hundreds, so only the first few are drawn at first. */
function GroupRows<Row extends ToolDisplayRow>({ groups, renderRow, t }: {
  groups: readonly (readonly Row[])[]; renderRow: (row: Row) => ReactNode; t: ReturnType<typeof useT>;
}): ReactNode {
  const [all, setAll] = useState(false);
  const shown = all ? groups : groups.slice(0, GROUP_ROW_LIMIT);
  return <div className="jini-message-tools">
    {shown.map((calls) => calls.length === 1 ? renderRow(calls[0]!) : <RepeatedToolCalls key={calls[0]!.id} {...{ calls, renderRow, t }} />)}
    {shown.length < groups.length
      ? <button type="button" className="jini-tool-group__toggle" onClick={() => setAll(true)}>{t('Show {count} more', { count: groups.length - shown.length })}</button>
      : null}
  </div>;
}

function RepeatedToolCalls<Row extends ToolDisplayRow>({ calls, renderRow, t }: {
  calls: readonly Row[]; renderRow: (row: Row) => ReactNode; t: ReturnType<typeof useT>;
}): ReactNode {
  const first = calls[0]!;
  const [open, setOpen] = useState(false);
  const name = humanizeToolName({ name: first.name }, { input: first.use?.input, title: first.use?.title });
  // The turn summary excludes retries already recovered. This disclosure counts the actual failed calls inside it.
  const failed = calls.filter((row) => isFailedToolRow({ row })).length;
  const label = `${name} ×${calls.length}${failed ? ` · ${t('{count} failed', { count: failed })}` : ''}`;
  return <div className="jini-tool-group__repeated">
    <button type="button" className="jini-tool-group__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
    {open ? <div className="jini-message-tools">{calls.map(renderRow)}</div> : null}
  </div>;
}

/** The one-line disclosure button: the tool summary, or a bare "Show" under the failure-only layout. */
function ToolGroupToggle({ group, failureOnly, t }: {
  group: ReturnType<typeof useToolCallGroup>;
  failureOnly: boolean;
  t: ReturnType<typeof useT>;
}) {
  return (
    <button type="button" className="jini-tool-group__toggle" aria-expanded={group.open} onClick={group.toggle}>
      <span className={`jini-tool-group__label${group.running ? ' shimmer-text' : ''}`}>{failureOnly ? t('Show') : group.label}</span>
      {!failureOnly && group.failureLabel ? <span className="jini-tool-group__failed"> · {group.failureLabel}</span> : null}
      <Icon name={group.open ? 'chevron-down' : 'chevron-right'} size={12} />
    </button>
  );
}
