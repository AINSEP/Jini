import { isAbortError } from '@jini-ai/core/text';
import { useState } from 'react';
import { agentHandle } from '@jini-ai/core/agent-handles';
import { Dialog, TextArea, TextField, useFetchMutation } from '../../../react/kit.js';
import { widgetsEnglish } from '../../messages.en.js';
import type { WidgetsTranslate } from '../../models.js';
import type { AdminWidgetsPort } from '../../ports.js';
import { WIDGET_QUERY_KEYS } from '../hooks/WidgetsQuery.hooks.js';

type Block = Awaited<ReturnType<NonNullable<AdminWidgetsPort['createBlock']>>>['instance'];
interface BlockActionProps {
  api: Pick<AdminWidgetsPort, 'createBlock'>;
  t?: WidgetsTranslate;
  onSaved?: (instance: Block) => void;
}

/** The selection can collapse when the dialog takes focus. Capture it on open. */
export function SaveAsReusableBlock(props: BlockActionProps & { html: string }) {
  return <BlockAction {...props} />;
}

export function BlockAction({ api, t = widgetsEnglish, html, onSaved }: BlockActionProps & { html?: string }) {
  const [draft, setDraft] = useState<{ html: string; selected: boolean } | null>(null);
  if (!api.createBlock) return null;
  const label = html === undefined ? t('New reusable block') : t('Save as reusable block');
  return <>
    <button type="button" className="btn-secondary" disabled={!draft && html !== undefined && !html.trim()}
      onClick={() => setDraft({ html: html ?? '', selected: html !== undefined })}
      {...agentHandle({ handle: 'widgets-block-new' }, { role: 'button', label })}>{label}</button>
    {draft && <BlockDialog {...draft} api={api} label={label} t={t} close={() => setDraft(null)}
      saved={instance => { setDraft(null); onSaved?.(instance); }} />}
  </>;
}

function BlockDialog({ api, label, t, html: initial, selected, close, saved, useFetchMutationHook = useFetchMutation }: {
  useFetchMutationHook?: typeof useFetchMutation;
  api: BlockActionProps['api']; label: string; t: WidgetsTranslate; html: string; selected: boolean;
  close: () => void; saved: (instance: Block) => void;
}) {
  const [title, setTitle] = useState('');
  const [html, setHtml] = useState(initial);
  const create = useFetchMutationHook({
    run: ({ input }: { input: { title: string; html: string } }) => api.createBlock!(input),
  }, { invalidates: [WIDGET_QUERY_KEYS.root] });
  const saving = create.status === 'pending';
  async function save() {
    let result;
    try {
      result = await create.mutate({ input: { title: title.trim(), html } });
    } catch (error) {
      if (isAbortError({ error })) create.reset();
      // The mutation exposes its status, but its server message is not display copy.
      return;
    }
    saved(result.instance);
  }
  return <Dialog open title={label} onClose={() => { if (!saving) close(); }} className="settings-dialog jini-domain-dialog">
    <div className="widget-config-fields">
      <TextField label={t('Title')} value={title} disabled={saving} onValueChange={({ value }) => setTitle(value)}
        attrs={agentHandle({ handle: 'widgets-block-title' }, { role: 'field', label: t('Title') })} />
      {!selected && <TextArea label={t('HTML')} value={html} className="page-html-source" rows={8}
        disabled={saving} onValueChange={({ value }) => setHtml(value)}
        attrs={agentHandle({ handle: 'widgets-block-html' }, { role: 'field', label: t('HTML') })} />}
      {create.status === 'error' && <p role="alert" className="save-error">{t('save failed')}</p>}
      <div className="editor-actions">
        <button type="button" disabled={saving || !title.trim() || !html.trim()} onClick={save}
          {...agentHandle({ handle: 'widgets-block-save' }, { role: 'button', label: t('Save') })}>
          {saving ? t('Saving…') : t('Save')}
        </button>
        <button type="button" className="btn-secondary" onClick={close} disabled={saving}
          {...agentHandle({ handle: 'widgets-block-cancel' }, { role: 'button', label: t('Cancel') })}>
          {t('Cancel')}
        </button>
      </div>
    </div>
  </Dialog>;
}
