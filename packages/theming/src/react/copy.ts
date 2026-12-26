import { appearanceRefusalText, type AppearanceRefusalCode, type ColorMode } from '../appearance.js';

/** Every word the Appearance page shows. Token names and descriptions come from `themeTokens`. */
export type AppearanceCopy = {
  label: string; tabsLabel: string; uiTab: string; themesTab: string; filesTab: string;
  optionsLabel: string; modeLabel: string; modes: Record<ColorMode, string>;
  fontLabel: string; themeFont: string; accentLabel: string; resetAccent: string;
  rememberThemeOverrides?: string; resetThemeOverrides?: string;
  addTheme: string; uploadFolder: string; uploadZip: string; remove: string; removeTheme: (name: string) => string;
  exportTheme: string; needsTitle: string; needsIntro: string; required: string; close: string;
  notSaved: string; notRemoved: string; notImported: string; notExported: string;
  refusals: Record<AppearanceRefusalCode, string>;
};

/** What a host replaces; anything left out stays in English. */
export type AppearanceCopyOverrides = Partial<Omit<AppearanceCopy, 'modes' | 'refusals'>> & {
  modes?: Partial<AppearanceCopy['modes']>; refusals?: Partial<AppearanceCopy['refusals']>;
};

export const defaultAppearanceCopy: AppearanceCopy = {
  label: 'Appearance', tabsLabel: 'Appearance sections', uiTab: 'UI', themesTab: 'Themes', filesTab: 'Theme files',
  optionsLabel: 'Theme options', modeLabel: 'Color mode', modes: { system: 'system', light: 'light', dark: 'dark' },
  fontLabel: 'Font', themeFont: 'Theme default', accentLabel: 'Accent colour', resetAccent: 'Reset to default',
  rememberThemeOverrides: 'Remember overrides for each theme', resetThemeOverrides: 'Reset this theme’s overrides',
  addTheme: 'Add a theme', uploadFolder: 'Upload folder', uploadZip: 'Upload zip', remove: 'Remove',
  removeTheme: name => `Remove ${name}`,
  exportTheme: 'Export theme', needsTitle: 'What a theme needs',
  needsIntro: 'Include manifest.json and theme.css. Tokens marked required define the theme.',
  required: 'Required', close: 'Close',
  notSaved: 'Appearance settings were not saved.', notRemoved: 'The theme was not removed.',
  notImported: 'The theme was not imported.', notExported: 'The theme was not exported.',
  refusals: appearanceRefusalText,
};

export function appearanceCopy({ modes, refusals, ...copy }: AppearanceCopyOverrides = {}): AppearanceCopy {
  return { ...defaultAppearanceCopy, ...copy,
    modes: { ...defaultAppearanceCopy.modes, ...modes }, refusals: { ...defaultAppearanceCopy.refusals, ...refusals } };
}
