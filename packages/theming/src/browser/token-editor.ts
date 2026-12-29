import type { AppearanceState, TokenOverridePatch } from '../appearance.js';
import { themeTokens, type ThemeToken } from '../contract.js';
import type { Scheme } from '../manifest.js';
import { composeThemeLayer, effectiveTokens } from '../package.js';
import { createJiniFallbackCss } from '../theme-bridge.js';
import { activeTheme, type BrowserThemeOptions } from './render.js';

export type ThemeTokenValue = {
  name: string;
  /** Contract metadata, if this token is part of the host's token contract. */
  definition: ThemeToken | undefined;
  /** Current CSS declaration, including fallback and appearance settings. May contain var(). */
  value: string | undefined;
  /** CSS declaration explicitly saved for this theme and scheme. */
  override: string | undefined;
};

/** A snapshot for the active theme, with writes bound to that theme and scheme. */
export type ThemeTokenEditor = {
  themeId: string;
  mode: Scheme;
  tokens: readonly ThemeTokenValue[];
  /** Pass null to remove the saved value of this token. */
  setToken(name: string, value: string | null): Promise<void>;
  /** Remove every saved token override for this theme in both schemes. */
  reset(): Promise<void>;
};

export function createTokenEditor(state: AppearanceState, mode: Scheme, options: BrowserThemeOptions,
  set: (patch: TokenOverridePatch) => Promise<void>): ThemeTokenEditor {
  const { base, custom } = activeTheme(state, options);
  const themeId = custom?.id ?? base.id;
  const sheets = custom ? [base.css, custom.css] : [base.css];
  const { rules } = composeThemeLayer(sheets, { ...state, theme: themeId }, options);
  // Preserve fallback priority while reading its lowered-specificity dark selector as a scheme block.
  const fallback = createJiniFallbackCss(options.fallback).replace(':where(:root)', ':root');
  const values = effectiveTokens([fallback, rules.join('\n')], mode, options);
  const definitions = new Map((options.tokenContract ?? themeTokens).map(token => [token.name, token]));
  const names = new Set([...definitions.keys(), ...values.keys()]);
  const saved = state.tokenOverrides?.[themeId]?.[mode];
  const tokens = Array.from(names, name => ({
    name, definition: definitions.get(name), value: values.get(name), override: saved?.[name],
  }));
  return {
    themeId, mode, tokens,
    setToken: (name, value) => set({ themeId, mode, tokens: { [name]: value } }),
    reset: () => set({ themeId, mode, reset: true }),
  };
}
