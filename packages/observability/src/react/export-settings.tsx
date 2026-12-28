/** @file The choice to send recorded figures to another service. The host keeps the settings and puts
 * them into force; this form holds no secret, only the name of one the host has stored. */
import { createContext, useContext, useState, type FormEvent } from 'react';
import type {
  AiExportFields, ExportedRecord, ObservabilityExportSettings, ObservabilityExportTarget,
} from '@jini-ai/core/contracts/observability-module';
import { failureOf, type ReadFailure } from './model.js';
import { Failure } from './row-list.js';

export interface ExportSettingsControl {
  /** The settings now in force. */
  readonly value: ObservabilityExportSettings;
  /** Stores them and puts them into force. A rejection is shown, and the form keeps what was typed. */
  readonly onSave: (settings: ObservabilityExportSettings) => void | Promise<void>;
}

export type ExportSettingsCardProps = ExportSettingsControl & { readonly translate?: ((key: string) => string) | undefined };

type Kind = ExportedRecord['kind'];
type Translate = (key: string) => string;

const KINDS: readonly (readonly [Kind, string])[] = [
  ['span', 'How long operations took'],
  ['metric', 'Counts and measurements'],
  ['error', 'Errors, with private details masked'],
];
const AI_FIELDS: readonly (readonly [keyof AiExportFields, string])[] = [
  ['model', 'Provider and model'],
  ['toolNames', 'Tool names'],
  ['tokens', 'Token counts'],
];

interface Draft {
  readonly enabled: boolean;
  readonly endpoint: string;
  readonly credentialRef: string;
  readonly kinds: readonly Kind[];
  readonly aiFields: AiExportFields;
}

function draftOf(value: ObservabilityExportSettings): Draft {
  if (!value.enabled) {
    return {
      enabled: false, endpoint: '', credentialRef: '',
      kinds: KINDS.map(([kind]) => kind), aiFields: { model: false, toolNames: false, tokens: false },
    };
  }
  const { endpoint, credentialRef } = value.target;
  return { enabled: true, endpoint, credentialRef: credentialRef ?? '', kinds: value.kinds, aiFields: value.aiFields };
}

/** Extra headers and service options are not edited here. They are kept only while the address is the
 * same, so a stored secret named in a header is not sent to a new one. */
function targetOf(draft: Draft, before: ObservabilityExportSettings): ObservabilityExportTarget {
  const endpoint = draft.endpoint.trim();
  const kept = before.enabled && before.target.endpoint === endpoint ? before.target : undefined;
  return { ...kept, endpoint, credentialRef: draft.credentialRef.trim() === '' ? null : draft.credentialRef.trim() };
}

function settingsOf(draft: Draft, before: ObservabilityExportSettings): ObservabilityExportSettings {
  if (!draft.enabled) return { enabled: false };
  return { enabled: true, target: targetOf(draft, before), kinds: draft.kinds, aiFields: draft.aiFields };
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="jini-obs-check">
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

interface FieldsProps {
  readonly draft: Draft;
  readonly change: (part: Partial<Draft>) => void;
  readonly translate: Translate;
}

function Destination({ draft, change, translate }: FieldsProps) {
  return (
    <>
      <label className="jini-obs-field">
        {translate('Address of the service')}
        <input type="url" required value={draft.endpoint} onChange={event => change({ endpoint: event.target.value })} />
      </label>
      <label className="jini-obs-field">
        {translate('Name of the stored secret')}
        <input type="text" autoComplete="off" spellCheck={false} value={draft.credentialRef}
          onChange={event => change({ credentialRef: event.target.value })} />
      </label>
      <p className="jini-obs-note">{translate('Leave the name empty when the service needs no secret. Never type the secret itself here.')}</p>
    </>
  );
}

function Contents({ draft, change, translate }: FieldsProps) {
  const toggle = (kind: Kind, on: boolean) => change({ kinds: on ? [...draft.kinds, kind] : draft.kinds.filter(entry => entry !== kind) });
  return (
    <>
      <fieldset>
        <legend>{translate('What to send')}</legend>
        {KINDS.map(([kind, label]) => (
          <Check key={kind} label={translate(label)} checked={draft.kinds.includes(kind)} onChange={on => toggle(kind, on)} />
        ))}
      </fieldset>
      <fieldset>
        <legend>{translate('AI details to include')}</legend>
        {AI_FIELDS.map(([field, label]) => (
          <Check key={field} label={translate(label)} checked={draft.aiFields[field]}
            onChange={on => change({ aiFields: { ...draft.aiFields, [field]: on } })} />
        ))}
        <p className="jini-obs-note">{translate('The name of the agent is always sent with AI work.')}</p>
      </fieldset>
    </>
  );
}

export interface SaveState {
  readonly busy: boolean;
  readonly saved?: boolean;
  readonly failure?: ReadFailure;
}

export function useSave<Settings = ObservabilityExportSettings>(
  onSave: (settings: Settings) => void | Promise<void>, code = 'observability_export_save_failed',
) {
  const [state, setState] = useState<SaveState>({ busy: false });
  const save = async (settings: Settings) => {
    setState({ busy: true });
    try {
      await onSave(settings);
      setState({ busy: false, saved: true });
    } catch (error) {
      setState({ busy: false, failure: failureOf(error, code) });
    }
  };
  return { state, save, reset: () => setState({ busy: false }) };
}

/** `saving` is held above the keyed form: a host that updates `value` in `onSave` starts the form again,
 * and what became of the save must still show. */
function SettingsForm({ value, translate, saving }: Pick<ExportSettingsControl, 'value'> & {
  translate: Translate; saving: ReturnType<typeof useSave<ObservabilityExportSettings>>;
}) {
  const [draft, setDraft] = useState(() => draftOf(value));
  const { state, save, reset } = saving;
  const change = (part: Partial<Draft>) => {
    setDraft(current => ({ ...current, ...part }));
    reset();
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    void save(settingsOf(draft, value));
  };
  return (
    <form className="jini-obs jini-obs-form" aria-label={translate('Export settings')} onSubmit={submit}>
      <Check label={translate('Send recorded figures to another service')} checked={draft.enabled} onChange={enabled => change({ enabled })} />
      {draft.enabled ? (
        <>
          <Destination draft={draft} change={change} translate={translate} />
          <Contents draft={draft} change={change} translate={translate} />
        </>
      ) : null}
      <p className="jini-obs-note">{translate('Prompts and replies are never sent from here. A service such as Langfuse is set up separately, and it sends prompts and replies when capture is full.')}</p>
      {state.failure === undefined ? null : <Failure failure={state.failure} retry={() => submit()} translate={translate} />}
      {state.saved === true ? <p role="status" className="jini-obs-status">{translate('Export settings were saved.')}</p> : null}
      <button type="submit" className="jini-obs-button jini-obs-button--primary" disabled={state.busy || (draft.enabled && draft.kinds.length === 0)}>
        {translate('Save')}
      </button>
    </form>
  );
}

/** The form starts again when the settings in force change. */
export function ExportSettingsCard({ value, onSave, translate = key => key, useSaveHook = useSave }: ExportSettingsCardProps & {
  useSaveHook?: typeof useSave<ObservabilityExportSettings> | undefined;
}) {
  const saving = useSaveHook(onSave);
  return <SettingsForm key={JSON.stringify(value)} value={value} translate={translate} saving={saving} />;
}

export const ExportSettingsContext = createContext<(ExportSettingsControl & { translate: Translate }) | undefined>(undefined);

/** The card as a panel of the page's export tab. */
export function ExportSettingsPanel() {
  const control = useContext(ExportSettingsContext);
  return control === undefined ? null : <ExportSettingsCard {...control} />;
}
