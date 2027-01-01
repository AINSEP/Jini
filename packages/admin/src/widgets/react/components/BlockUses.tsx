import { isAbortError } from '@jini-ai/core/text';
import { useState } from 'react';
import { agentHandle, buildAgentListHandles } from '@jini-ai/core/agent-handles';
import { useFetchMutation } from '../../../react/kit.js';
import type { AdminWidgetWhereUsed, AdminWidgetWhereUsedReference, WidgetsTranslate } from '../../models.js';
import type { AdminWidgetsPort } from '../../ports.js';
import { separationTarget } from '../../blocks.js';
import { whereUsedSourceHref } from '../../rules.js';
import { WIDGET_QUERY_KEYS } from '../hooks/WidgetsQuery.hooks.js';

type Target = NonNullable<ReturnType<typeof separationTarget>>;
interface UsesProps {
  api: AdminWidgetsPort;
  id: string;
  uses: AdminWidgetWhereUsed | undefined;
  t: WidgetsTranslate;
  disabled?: boolean | undefined;
  onBusy?: (busy: boolean) => void;
  onEmpty?: () => void;
}

/** Refresh just the references after separation. Reloading the editor would discard its draft,
 * and removing one reference locally leaves stale versions for other copies on that page. */
function useBlockUses({ api, id, uses, onBusy, onEmpty }: UsesProps) {
  const [updated, setUpdated] = useState<{ original: typeof uses; next: typeof uses }>();
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed'>('idle');
  const mutation = useFetchMutation({
    run: ({ input }: { input: Target }) => api.separateBlock!(input),
  }, { invalidates: [WIDGET_QUERY_KEYS.root] });
  async function separate(input: Target) {
    setStatus('busy');
    onBusy?.(true);
    let failed = false;
    try {
      await mutation.mutate({ input });
    } catch (error) {
      failed = !isAbortError({ error });
    }
    try {
      const { whereUsed } = await api.getWidget({ id });
      setUpdated({ original: uses, next: whereUsed });
      if (!whereUsed.count) onEmpty?.();
    } catch (error) {
      if (!isAbortError({ error })) setUpdated({ original: uses, next: undefined });
    } finally {
      setStatus(failed ? 'failed' : 'idle');
      onBusy?.(false);
    }
  }
  return { current: updated && updated.original === uses ? updated.next : uses, status, separate };
}

function SourceLink({ source, handle }: { source: AdminWidgetWhereUsedReference; handle: string }) {
  const name = source.title || source.sourceEntryId;
  const href = whereUsedSourceHref({ ...source, entryKind: source.entryKind ?? 'page' });
  return href ? <a href={href} target="_blank" rel="noreferrer"
    {...agentHandle({ handle: handle + '-open' }, { role: 'link', label: name })}>{name}</a> : <span>{name}</span>;
}

export function BlockUses({ useBlockUsesHook = useBlockUses, ...props }: UsesProps & { useBlockUsesHook?: typeof useBlockUses }) {
  const { api, id, t } = props;
  const { current, status, separate } = useBlockUsesHook(props);
  if (!current) return <p role="alert">{t('Could not load this widget.')}</p>;
  const handles = buildAgentListHandles({ prefix: 'widget-use', ids: current.references.map((r, i) => r.sourceEntryId + '-' + i) });
  return <>
    <strong>{t('Used on')}</strong>
    {!current.references.length && <p role="status">{t('No pages use this block.')}</p>}
    {status === 'failed' && <p role="alert" className="save-error">{t('Could not separate this copy.')}</p>}
    <ul className="jini-widget-uses">
      {current.references.map((source, index) => {
        const input = separationTarget({ id, source });
        const handle = handles[index]!;
        const label = t('Make this copy separate');
        const name = [label, source.title || source.sourceEntryId, index + 1].join(' · ');
        return <li key={handle}>
          <SourceLink handle={handle} source={source} />
          {input && api.separateBlock && <button type="button" className="btn-secondary" aria-label={name}
            disabled={props.disabled || status === 'busy'} onClick={() => separate(input)}
            {...agentHandle({ handle: handle + '-separate' }, { role: 'button', label: name })}>{label}</button>}
        </li>;
      })}
    </ul>
  </>;
}
