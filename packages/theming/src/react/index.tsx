import { useId, useRef, useState, type ChangeEvent, type ReactElement, type RefObject } from 'react';
import { appearanceRefusalText, isAccent, modes, type AppearanceRefusalCode, type AppearanceSettings, type AppearanceState, type FontChoice, type ThemeCard } from '../appearance.js';
import { themeTokens } from '../contract.js';
import type { ThemeCssOptions } from '../css.js';
import { asRecord, swatchKeys, type Scheme } from '../manifest.js';
import type { ExportedTheme, ThemePackageUpload } from '../package.js';
import { downloadTheme, readThemeUpload } from './files.js';

export { readThemeUpload };

export type AppearanceClient = {
  set(patch: Partial<AppearanceSettings>): Promise<void>;
  importTheme(input: { package: ThemePackageUpload }): Promise<void>;
  remove(input: { id: string }): Promise<void>;
  exportActive(): Promise<ExportedTheme>;
};

export type AppearanceProps = ThemeCssOptions & {
  state: AppearanceState;
  resolvedScheme: Scheme;
  client: AppearanceClient;
  fontChoices?: readonly FontChoice[];
};

type Run = (work: () => Promise<void>, refusal: string) => Promise<void>;

function Card({ theme, selected, busy, onSelect, onRemove }: {
  theme: ThemeCard; selected: boolean; busy: boolean; onSelect: () => void; onRemove: () => void;
}): ReactElement {
  return <div className="jini-appearance-card">
    <button type="button" className="jini-appearance-choose" aria-label={theme.name} aria-pressed={selected} disabled={busy} onClick={onSelect}>
      <strong>{theme.name}</strong>
      {theme.description && <span>{theme.description}</span>}
      {theme.preview && <span className="jini-appearance-swatches" aria-hidden="true">
        {(['light', 'dark'] as const).map(scheme => <span key={scheme}>
          {swatchKeys.map(key => <span key={key} style={{ backgroundColor: theme.preview?.[scheme][key] }} />)}
        </span>)}
      </span>}
    </button>
    {!theme.builtIn && <button type="button" aria-label={`Remove ${theme.name}`} disabled={busy} onClick={onRemove}>Remove</button>}
  </div>;
}

function AddCard({ busy, onFiles }: { busy: boolean; onFiles: (files: File[]) => void }): ReactElement {
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (files.length) onFiles(files);
  };
  return <fieldset className="jini-appearance-card" disabled={busy}>
    <legend>Add design system</legend>
    <label>Upload folder <input type="file" {...{ webkitdirectory: '' }} multiple onChange={onChange} /></label>
    <label>Upload zip <input type="file" accept=".zip,application/zip" onChange={onChange} /></label>
  </fieldset>;
}

function ContractDialog({ dialog }: { dialog: RefObject<HTMLDialogElement | null> }): ReactElement {
  const title = useId();
  return <dialog className="jini-appearance-contract" ref={dialog} aria-labelledby={title}>
    <h2 id={title}>What a design system needs</h2>
    <p>Include manifest.json and theme.css. Tokens marked required define the design system.</p>
    <dl>
      {themeTokens.map(({ name, group, description, required }) => <div key={name}>
        <dt><code>{name}</code> · {group}{required && ' · Required'}</dt>
        <dd>{description}</dd>
      </div>)}
    </dl>
    <form method="dialog"><button type="submit">Close</button></form>
  </dialog>;
}

function initialAccent(state: AppearanceState, scheme: Scheme): string {
  const theme = state.themes.find(item => item.id === state.theme);
  const fromTheme = theme?.preview?.[scheme].accent;
  if (state.accent) return state.accent;
  return isAccent(fromTheme) ? fromTheme : '';
}

function Controls({ state, resolvedScheme, fontChoices, busy, set }: {
  state: AppearanceState; resolvedScheme: Scheme; fontChoices: readonly FontChoice[]; busy: boolean; set: (patch: Partial<AppearanceSettings>) => void;
}): ReactElement {
  return <fieldset className="jini-appearance-controls" disabled={busy}>
    <legend>Theme options</legend>
    <label>Color mode <select value={state.mode} onChange={event => set({ mode: event.currentTarget.value as AppearanceSettings['mode'] })}>
      {modes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
    </select></label>
    <label>Font <select value={state.font} onChange={event => set({ font: event.currentTarget.value })}>
      <option value="theme">Theme default</option>
      {fontChoices.filter(font => font.id !== 'theme').map(font => <option key={font.id} value={font.id}>{font.label}</option>)}
    </select></label>
    <label>Accent colour <input type="color" value={initialAccent(state, resolvedScheme)} onChange={event => set({ accent: event.currentTarget.value })} /></label>
    <button type="button" disabled={state.accent === null} onClick={() => set({ accent: null })}>Reset to default</button>
  </fieldset>;
}

function applyUpload(files: File[], { client, allowedFontImports, packageLimits }: AppearanceProps, setError: (error: string) => void): () => Promise<void> {
  return async () => {
    const parsed = await readThemeUpload(files, { ...(allowedFontImports ? { allowedFontImports } : {}), ...(packageLimits === undefined ? {} : { packageLimits }) });
    if (!parsed.ok) return setError(parsed.error);
    await client.importTheme({ package: parsed.value });
  };
}

function refusalText(error: unknown, fallback: string): string {
  const code = asRecord(error)?.code;
  if (typeof code !== 'string' || !Object.hasOwn(appearanceRefusalText, code)) return fallback;
  return appearanceRefusalText[code as AppearanceRefusalCode];
}

/** Controlled settings, with storage and networking supplied by the host. */
export function Appearance(props: AppearanceProps): ReactElement {
  const { state, resolvedScheme, client, fontChoices = [] } = props;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const run: Run = async (work, refusal) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error) {
      setError(refusalText(error, refusal));
    } finally {
      setBusy(false);
    }
  };
  const set = (patch: Partial<AppearanceSettings>) => void run(() => client.set(patch), 'Appearance settings were not saved.');
  return <section className="jini-appearance" aria-label="Appearance">
    <div className="jini-appearance-grid">
      {state.themes.map(theme => <Card key={theme.id} theme={theme} selected={state.theme === theme.id} busy={busy}
        onSelect={() => set({ theme: theme.id })}
        onRemove={() => void run(() => client.remove({ id: theme.id }), 'The design system was not removed.')} />)}
      <AddCard busy={busy} onFiles={files => void run(applyUpload(files, props, setError), 'The design system was not imported.')} />
    </div>
    <Controls state={state} resolvedScheme={resolvedScheme} fontChoices={fontChoices} busy={busy} set={set} />
    <div className="jini-appearance-actions">
      <button type="button" disabled={busy} onClick={() => void run(async () => downloadTheme(await client.exportActive()), 'The design system was not exported.')}>Export design system</button>
      <button type="button" onClick={() => dialog.current?.showModal()}>What a design system needs</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <ContractDialog dialog={dialog} />
  </section>;
}
