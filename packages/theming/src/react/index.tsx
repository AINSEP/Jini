import { useId, useRef, useState, type ChangeEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { isAccent, modes, type AppearancePatch, type AppearanceRefusalCode, type AppearanceSettings, type AppearanceState, type FontChoice, type ThemeCard } from '../appearance.js';
import { themeTokens, type ThemeToken } from '../contract.js';
import type { ThemeCssOptions } from '../css.js';
import { asRecord, swatchKeys, type Scheme } from '../manifest.js';
import type { ExportedTheme, ThemePackageUpload } from '../package.js';
import { appearanceCopy, type AppearanceCopy, type AppearanceCopyOverrides, type ResolvedAppearanceCopy } from './copy.js';
import { downloadTheme, readThemeUpload } from '../files.js';
import { TokenControls, type TokenEditorReader } from './token-controls.js';
import { ThemeFileTools } from './theme-file-tools.js';
import { placeTabs, Tabs, type AppearanceHostTab, type AppearanceTab, type AppearanceTabControl } from './tabs.js';

export { downloadTheme, readThemeUpload };
export { zipTheme } from '../files.js';
export { defaultAppearanceCopy, type AppearanceCopy, type AppearanceCopyOverrides } from './copy.js';
export type { AppearanceHostTab, AppearanceTabControl } from './tabs.js';

export type AppearanceClient = TokenEditorReader & {
  set(patch: AppearancePatch): Promise<void>;
  importTheme(input: { package: ThemePackageUpload }): Promise<void>;
  remove(input: { id: string }): Promise<void>;
  exportActive(): Promise<ExportedTheme>;
};

export type AppearanceProps = ThemeCssOptions & AppearanceTabControl & {
  state: AppearanceState;
  resolvedScheme: Scheme;
  client: AppearanceClient;
  fontChoices?: readonly FontChoice[];
  copy?: AppearanceCopyOverrides;
  /** The host's own tabs, among `ui`, `themes` and `files`. */
  extraTabs?: readonly AppearanceHostTab[];
  /** Enable editing a copy and downloading CSS or a starter package. */
  themeFileTools?: boolean;
  /** Host actions or content in the built-in Theme files tab. */
  extraThemeFiles?: ReactNode;
  /** Also offer picking a theme's files without their folders. Off by default. */
  looseFiles?: boolean;
};

type Run = (work: () => Promise<void>, refusal: string) => Promise<void>;

function Card({ theme, selected, busy, copy, onSelect, onRemove }: {
  theme: ThemeCard; selected: boolean; busy: boolean; copy: AppearanceCopy; onSelect: () => void; onRemove: () => void;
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
    {!theme.builtIn && <button type="button" aria-label={copy.removeTheme(theme.name)} disabled={busy} onClick={onRemove}>{copy.remove}</button>}
  </div>;
}

function AddCard({ busy, copy, looseFiles, onFiles }: {
  busy: boolean; copy: ResolvedAppearanceCopy; looseFiles: boolean; onFiles: (files: File[]) => void;
}): ReactElement {
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (files.length) onFiles(files);
  };
  return <fieldset className="jini-appearance-card jini-appearance-upload" disabled={busy}>
    <legend>{copy.addTheme}</legend>
    <label>{copy.uploadFolder} <input type="file" {...{ webkitdirectory: '' }} multiple onChange={onChange} /></label>
    <label>{copy.uploadZip} <input type="file" accept=".zip,application/zip" onChange={onChange} /></label>
    {looseFiles && <label>{copy.uploadFiles} <input type="file" accept=".json,.css,.woff2,.webp,.png,.jpg,.jpeg" multiple onChange={onChange} /></label>}
  </fieldset>;
}

function ContractDialog({ dialog, copy, tokens }: {
  dialog: RefObject<HTMLDialogElement | null>; copy: AppearanceCopy; tokens: readonly ThemeToken[];
}): ReactElement {
  const title = useId();
  return <dialog className="jini-appearance-contract" ref={dialog} aria-labelledby={title}>
    <h2 id={title}>{copy.needsTitle}</h2>
    <p>{copy.needsIntro}</p>
    <dl>
      {tokens.map(({ name, group, description, required }) => <div key={name}>
        <dt><code>{name}</code> · {group}{required && ` · ${copy.required}`}</dt>
        <dd>{description}</dd>
      </div>)}
    </dl>
    <form method="dialog"><button type="submit">{copy.close}</button></form>
  </dialog>;
}

function editedAccent(accent: AppearanceState['schemeAccents'], scheme: Scheme, color: string) {
  return accent ? { schemeAccents: { ...accent, [scheme]: color } } : { accent: color };
}

function initialAccent(state: AppearanceState, scheme: Scheme): string {
  const theme = state.themes.find(item => item.id === state.theme);
  const fromTheme = theme?.preview?.[scheme].accent;
  if (state.schemeAccents) return state.schemeAccents[scheme];
  if (state.accent) return state.accent;
  return isAccent(fromTheme) ? fromTheme : '';
}

function Controls({ state, resolvedScheme, fontChoices, busy, copy, set, tokens, client }: {
  tokens: readonly ThemeToken[];
  client: TokenEditorReader;
  state: AppearanceState; resolvedScheme: Scheme; fontChoices: readonly FontChoice[]; busy: boolean; copy: ResolvedAppearanceCopy; set: (patch: AppearancePatch) => void;
}): ReactElement {
  return <fieldset className="jini-appearance-controls" disabled={busy}>
    <legend>{copy.optionsLabel}</legend>
    <label>{copy.modeLabel} <select value={state.mode} onChange={event => set({ mode: event.currentTarget.value as AppearanceSettings['mode'] })}>
      {modes.map(mode => <option key={mode} value={mode}>{copy.modes[mode]}</option>)}
    </select></label>
    <label>{copy.fontLabel} <select value={state.font} onChange={event => set({ font: event.currentTarget.value })}>
      <option value="theme">{copy.themeFont}</option>
      {fontChoices.filter(font => font.id !== 'theme').map(font => <option key={font.id} value={font.id}>{font.label}</option>)}
    </select></label>
    <label>{copy.accentLabel} <input type="color" value={initialAccent(state, resolvedScheme)} onChange={event => set(editedAccent(state.schemeAccents, resolvedScheme, event.currentTarget.value))} /></label>
    {state.rememberThemeOverrides !== undefined && <ThemeOverrideControls state={state} copy={copy} set={set} />}
    {state.tokenOverrides && <TokenControls key={state.theme} state={state} scheme={resolvedScheme} copy={copy} set={set} tokens={tokens} client={client} />}
    <button type="button" disabled={state.accent === null && !state.schemeAccents} onClick={() => set({ accent: null })}>{copy.resetAccent}</button>
  </fieldset>;
}

function ThemeOverrideControls({ state, copy, set }: {
  state: AppearanceState; copy: AppearanceCopy; set: (patch: AppearancePatch) => void;
}): ReactElement {
  return <>
    <label><input type="checkbox" checked={state.rememberThemeOverrides}
      onChange={event => set({ rememberThemeOverrides: event.currentTarget.checked })} /> {copy.rememberThemeOverrides}</label>
    <button type="button" disabled={!state.rememberThemeOverrides || (state.font === 'theme' && state.accent === null && !state.schemeAccents)}
      onClick={() => set({ resetThemeOverrides: true })}>{copy.resetThemeOverrides}</button>
  </>;
}

function uploadOptions({ allowedFontImports, packageLimits, tokenContract, looseFiles }: AppearanceProps) {
  return {
    ...(allowedFontImports ? { allowedFontImports } : {}), ...(packageLimits === undefined ? {} : { packageLimits }),
    ...(tokenContract ? { tokenContract } : {}), ...(looseFiles ? { looseFiles } : {}),
  };
}

function applyUpload(files: File[], page: AppearanceProps, setError: (error: string) => void): () => Promise<void> {
  const { client } = page;
  return async () => {
    const parsed = await readThemeUpload(files, uploadOptions(page));
    if (!parsed.ok) return setError(parsed.error);
    await client.importTheme({ package: parsed.value });
  };
}

function refusalText(error: unknown, fallback: string, refusals: AppearanceCopy['refusals']): string {
  const code = asRecord(error)?.code;
  if (typeof code !== 'string' || !Object.hasOwn(refusals, code)) return fallback;
  return refusals[code as AppearanceRefusalCode];
}

function useAction(refusals: AppearanceCopy['refusals']) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run: Run = async (work, refusal) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error) {
      setError(refusalText(error, refusal, refusals));
    } finally {
      setBusy(false);
    }
  };
  return { error, setError, busy, run };
}

type PanelProps = {
  page: AppearanceProps; copy: ResolvedAppearanceCopy; action: ReturnType<typeof useAction>;
  set: (patch: AppearancePatch) => void;
};

function ThemesPanel({ page, copy, action: { busy, run, setError }, set }: PanelProps): ReactElement {
  const { state, client } = page;
  return <div className="jini-appearance-grid">
    {state.themes.map(theme => <Card key={theme.id} theme={theme} selected={state.theme === theme.id} busy={busy} copy={copy}
      onSelect={() => set({ theme: theme.id })}
      onRemove={() => void run(() => client.remove({ id: theme.id }), copy.notRemoved)} />)}
    <AddCard busy={busy} copy={copy} looseFiles={page.looseFiles === true} onFiles={files => void run(applyUpload(files, page, setError), copy.notImported)} />
  </div>;
}

function FilesPanel({ page, copy, action: { busy, run }, onShowContract }: PanelProps & { onShowContract: () => void }): ReactElement {
  const { client, state, themeFileTools, extraThemeFiles, tokenContract } = page;
  return <div className="jini-appearance-actions">
    <button type="button" disabled={busy} onClick={() => void run(async () => downloadTheme(await client.exportActive()), copy.notExported)}>{copy.exportTheme}</button>
    <button type="button" onClick={onShowContract}>{copy.needsTitle}</button>
    {themeFileTools && <ThemeFileTools key={state.theme} client={client} busy={busy} copy={copy} run={run} tokenContract={tokenContract} />}
    {extraThemeFiles}
  </div>;
}

/** Controlled settings, with storage and networking supplied by the host. */
export function Appearance({ useActionHook = useAction, ...props }: AppearanceProps & { useActionHook?: typeof useAction }): ReactElement {
  const { state, resolvedScheme, client, fontChoices = [], extraTabs = [], tab, onTabChange } = props;
  const copy = appearanceCopy(props.copy);
  const tokens = props.tokenContract ?? themeTokens;
  const action = useActionHook(copy.refusals);
  const dialog = useRef<HTMLDialogElement>(null);
  const set = (patch: AppearancePatch) => void action.run(() => client.set(patch), copy.notSaved);
  const panel: PanelProps = { page: props, copy, action, set };
  const builtIn: AppearanceTab[] = [
    { id: 'ui', label: copy.uiTab, content: <Controls state={state} resolvedScheme={resolvedScheme} fontChoices={fontChoices} busy={action.busy} copy={copy} set={set} tokens={tokens} client={client} /> },
    { id: 'themes', label: copy.themesTab, content: <ThemesPanel {...panel} /> },
    { id: 'files', label: copy.filesTab, content: <FilesPanel {...panel} onShowContract={() => dialog.current?.showModal()} /> },
  ];
  return <section className="jini-appearance" aria-label={copy.label}>
    <Tabs tabs={placeTabs(builtIn, extraTabs)} label={copy.tabsLabel}
      {...(tab === undefined ? {} : { tab })} {...(onTabChange ? { onTabChange } : {})} />
    {action.error && <p role="alert">{action.error}</p>}
    <ContractDialog dialog={dialog} copy={copy} tokens={tokens} />
  </section>;
}

export { TokenControls };
