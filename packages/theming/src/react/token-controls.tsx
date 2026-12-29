import { useId, useState } from 'react';
import type { AppearancePatch, AppearanceState } from '../appearance.js';
import type { ThemeToken } from '../contract.js';
import type { Scheme } from '../manifest.js';
import type { ResolvedAppearanceCopy } from './copy.js';

export function TokenControls({ state, scheme, copy, set, tokens }: {
  tokens: readonly ThemeToken[];
  state: AppearanceState; scheme: Scheme; copy: ResolvedAppearanceCopy; set: (patch: AppearancePatch) => void;
}) {
  const [mode, chooseMode] = useState(scheme);
  const [token, chooseToken] = useState('');
  const [draft, editValue] = useState<string>();
  const list = useId();
  const themeId = state.theme;
  const layer = state.tokenOverrides?.[themeId];
  const name = token.trim();
  const saved = layer?.[mode]?.[name];
  const value = draft ?? saved ?? '';
  const names = new Set([...tokens.map(({ name }) => name), ...Object.keys(layer?.[mode] ?? {})]);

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
    <button type="button" disabled={!name || !value.trim() || value === saved} onClick={() => submit(value)}>{copy.saveToken}</button>
    <button type="button" disabled={saved === undefined} onClick={() => submit(null)}>{copy.resetToken}</button>
    <button type="button" disabled={!layer} onClick={() => {
      set({ themeId, tokens: null });
      editValue(undefined);
    }}>{copy.resetTokens}</button>
  </fieldset>;
}
