import { useId, useState } from 'react';
import type { AppearancePatch, AppearanceState } from '../appearance.js';
import type { ThemeToken } from '../contract.js';
import type { Scheme } from '../manifest.js';
import type { ResolvedAppearanceCopy } from './copy.js';

export type TokenEditorReader = {
  /** Supply the effective declarations for the requested scheme from the host's theme runtime. */
  getTokenEditor?(mode: Scheme): { tokens: readonly { name: string; value: string | undefined }[] };
};

function tokenSelection({ state, mode, name, tokens, client }: {
  state: AppearanceState; mode: Scheme; name: string; tokens: readonly ThemeToken[]; client: TokenEditorReader;
}) {
  const layer = state.tokenOverrides?.[state.theme];
  const overrides = layer?.[mode];
  const saved = overrides?.[name];
  const currentTokens = client.getTokenEditor?.(mode).tokens ?? [];
  const current = saved ?? currentTokens.find(token => token.name === name)?.value ?? '';
  const names = new Set([
    ...tokens.map(token => token.name),
    ...currentTokens.map(token => token.name),
    ...Object.keys(overrides ?? {}),
  ]);
  return { layer, saved, current, names };
}

export function TokenControls({ state, scheme, copy, set, tokens, client }: {
  tokens: readonly ThemeToken[];
  client: TokenEditorReader;
  state: AppearanceState; scheme: Scheme; copy: ResolvedAppearanceCopy; set: (patch: AppearancePatch) => void;
}) {
  const [selectedMode, chooseMode] = useState<Scheme>();
  const mode = selectedMode ?? scheme;
  const [token, chooseToken] = useState('');
  const [draft, editValue] = useState<string>();
  const [draftMode, setDraftMode] = useState(mode);
  // A draft belongs to the scheme it was edited for.
  if (draftMode !== mode) {
    setDraftMode(mode);
    editValue(undefined);
  }
  const list = useId();
  const themeId = state.theme;
  const name = token.trim();
  const { layer, saved, current, names } = tokenSelection({ state, mode, name, tokens, client });
  const value = draft ?? current;

  function submit(value: string | null) {
    set({ themeId, mode, tokens: { [name]: value } });
    editValue(undefined);
  }

  return <fieldset className="jini-appearance-controls">
    <legend>{copy.tokenOverrides}</legend>
    <label>{copy.tokenMode} <select value={mode} onChange={event => {
      chooseMode(event.currentTarget.value as Scheme);
      editValue(undefined);
    }}>
      <option value="light">{copy.modes.light}</option>
      <option value="dark">{copy.modes.dark}</option>
    </select></label>
    <label>{copy.tokenName} <input list={list} value={token} onChange={event => {
      chooseToken(event.currentTarget.value);
      editValue(undefined);
    }} /></label>
    <datalist id={list}>{[...names].map(name => <option value={name} key={name} />)}</datalist>
    <label>{copy.tokenValue} <input value={value} onChange={event => editValue(event.currentTarget.value)} /></label>
    <button type="button" disabled={!name || !value.trim() || value === current} onClick={() => submit(value)}>{copy.saveToken}</button>
    <button type="button" disabled={saved === undefined} onClick={() => submit(null)}>{copy.resetToken}</button>
    <button type="button" disabled={!layer} onClick={() => {
      set({ themeId, tokens: null });
      editValue(undefined);
    }}>{copy.resetTokens}</button>
  </fieldset>;
}
