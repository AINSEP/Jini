import type { FormProviderDescription } from "@jini-ai/core/contracts/forms";
import type { FormEditorFieldsBodyProps } from './FormEditorFieldsBody.js';

/** Runtime metadata owns choices and public fields. Missing discovery never rewrites the saved draft.
 * @complexity O(p + f) render time/space for provider and configuration field counts; no I/O. */
export function FormProviderSettings({ provider = { id: 'builtin', config: {} }, providers, providersError, onProviderChange, t }: FormEditorFieldsBodyProps) {
  if (providers === undefined && !providersError) return <div className="field-group"><p role="status">{t('Loading form providers…')}</p></div>;
  const choices = providers ?? [];
  const selected = choices.find(item => item.id === provider.id);
  const unavailable = unavailableSettings({ selected, providersError, t });
  return <div className="field-group">
    <div className="field">
      <label className="field-label" htmlFor="form-provider">{t('Where answers go')}</label>
      <select id="form-provider" value={provider.id} disabled={choices.length === 0} onChange={event => onProviderChange?.({ id: event.target.value, config: {} })}>
        {choices.map(item => <option key={item.id} value={item.id} disabled={!item.available}>{t(item.label)}</option>)}
        {!selected ? <option value={provider.id}>{provider.id}</option> : null}
      </select>
    </div>
    {unavailable ? <p className="muted">{unavailable}</p> : <>
      {selected!.fields.map(field => <div className="field" key={field.key}>
        <label className="field-label" htmlFor={`form-provider-${field.key}`}>{t(field.label)}</label>
        <input id={`form-provider-${field.key}`} type={field.type} value={provider.config[field.key] ?? ''} onChange={event => onProviderChange?.({ id: provider.id, config: { ...provider.config, [field.key]: event.target.value } })} />
        {field.helpText ? <p className="muted">{t(field.helpText)}</p> : null}
      </div>)}
      <p className="muted">{t(selected!.answers)}</p>
      <p className="muted">{t(selected!.validation)}</p>
      {selected!.helpText ? <p className="muted">{t(selected!.helpText)}</p> : null}
    </>}
    <p className="muted">{t("If you change this, your fields and past answers are kept. Then publish again every page that shows this form.")}</p>
  </div>;
}

/** Keep discovery failure separate from editable configuration without replacing either value. */
function unavailableSettings({ selected, providersError, t }: { selected: FormProviderDescription | undefined; providersError: string | null | undefined; t: (key: string) => string }): string | null {
  if (providersError) return providersError;
  const storedProviderOff = t("This form can't collect answers because its form provider is off or failing. Enable its plugin in Plugins, or choose another form provider. Your saved selection is kept, and other changes still save.");
  if (!selected) return storedProviderOff;
  if (selected.available) return null;
  return selected.message ?? storedProviderOff;
}
