/** @file The limits for warnings about work that does not stop. The host keeps them and puts them into
 * force; a value out of range is refused there and its message shown here. */
import { createContext, useContext, useState, type FormEvent } from 'react';
import type { RunawaySettings } from '@jini-ai/core/contracts/observability-module';
import { Check, useSave } from './export-settings.js';
import { Failure } from './row-list.js';

export interface WarningSettingsControl {
  /** The settings now in force. */
  readonly value: RunawaySettings;
  /** Puts them into force and keeps them. A rejection is shown, and the form keeps what was typed. */
  readonly onSave: (settings: RunawaySettings) => void | Promise<void>;
}

export type WarningSettingsCardProps = WarningSettingsControl & { readonly translate?: ((key: string) => string) | undefined };

type NumberSetting = Exclude<keyof RunawaySettings, 'enabled' | 'expected'>;

const FIELDS: readonly (readonly [NumberSetting, string])[] = [
  ['repeatPerSecond', 'Repeats: calls of one name a second, at least'],
  ['repeatMinutes', 'Repeats: for this many minutes in a row'],
  ['repeatEvenness', 'Repeats: how even the rate is, from 0 to 1'],
  ['repeatTimesUsual', 'Repeats: times the usual rate'],
  ['cpuCores', 'Processor: cores kept busy, at least'],
  ['cpuMinutes', 'Processor: busy minutes needed'],
  ['cpuWindowMinutes', 'Processor: counted over this many minutes'],
  ['freezesPerHour', 'Freezes within an hour'],
  ['memoryGrowthMb', 'Memory: growth within an hour, in MB'],
  ['memoryLimitMb', 'Memory: most in use, in MB'],
  ['storageHourlyMb', 'Storage: growth in each of 3 hours in a row, in MB'],
  ['storageJumpMb', 'Storage: growth within an hour, in MB'],
  ['interruptAfterMinutes', 'Interrupt after this many minutes'],
];

interface Draft {
  readonly enabled: boolean;
  readonly numbers: Readonly<Record<string, string>>;
  readonly expected: string;
}

const draftOf = (value: RunawaySettings): Draft => ({
  enabled: value.enabled,
  numbers: Object.fromEntries(FIELDS.map(([name]) => [name, String(value[name])])), expected: value.expected.join('\n'),
});

function settingsOf(draft: Draft, before: RunawaySettings): RunawaySettings {
  const numbers = Object.fromEntries(FIELDS.map(([name]) => [name, Number(draft.numbers[name])]));
  const expected = draft.expected.split('\n').map(name => name.trim()).filter(name => name !== '');
  return { ...before, ...numbers, enabled: draft.enabled, expected };
}

/** `saving` is held above the keyed form, so what became of a save still shows when it changes `value`. */
function SettingsForm({ value, translate, saving }: Pick<WarningSettingsControl, 'value'> & {
  translate: (key: string) => string; saving: ReturnType<typeof useSave<RunawaySettings>>;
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
    <form className="jini-obs jini-obs-form" aria-label={translate('Warning limits')} onSubmit={submit}>
      <Check label={translate('Warn about work that does not stop')} checked={draft.enabled}
        onChange={enabled => change({ enabled })} />
      {FIELDS.map(([name, label]) => (
        <label key={name} className="jini-obs-field">
          {translate(label)}
          <input type="number" step="any" min="0" required value={draft.numbers[name]}
            onChange={event => change({ numbers: { ...draft.numbers, [name]: event.target.value } })} />
        </label>
      ))}
      <label className="jini-obs-field">
        {translate('Names that are meant to repeat, one a line')}
        <textarea rows={3} spellCheck={false} value={draft.expected} onChange={event => change({ expected: event.target.value })} />
      </label>
      {state.failure === undefined ? null : <Failure failure={state.failure} retry={() => submit()} translate={translate} />}
      {state.saved === true ? <p role="status" className="jini-obs-status">{translate('Warning limits were saved.')}</p> : null}
      <button type="submit" className="jini-obs-button jini-obs-button--primary" disabled={state.busy}>{translate('Save')}</button>
    </form>
  );
}

/** The form starts again when the settings in force change. */
export function WarningSettingsCard({ value, onSave, translate = key => key, useSaveHook = useSave }: WarningSettingsCardProps & {
  useSaveHook?: typeof useSave<RunawaySettings> | undefined;
}) {
  const saving = useSaveHook(onSave, 'observability_warning_settings_save_failed');
  return <SettingsForm key={JSON.stringify(value)} value={value} translate={translate} saving={saving} />;
}

export const WarningSettingsContext = createContext<(WarningSettingsControl & { translate: (key: string) => string }) | undefined>(undefined);

/** The card as a panel of the page's resources tab. */
export function WarningSettingsPanel() {
  const control = useContext(WarningSettingsContext);
  return control === undefined ? null : <WarningSettingsCard {...control} />;
}
