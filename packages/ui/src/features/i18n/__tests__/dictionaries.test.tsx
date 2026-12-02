import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider, useT } from '../context.js';
import { ACCENT_SWATCH_PRESETS } from '../../appearance/constants.js';
import { SETTINGS_DIALOG_DICTIONARIES } from '../dictionaries/index.js';
import { SETTINGS_DIALOG_EN } from '../dictionaries/settings-dialog.en.js';
import { SETTINGS_DIALOG_ES } from '../dictionaries/settings-dialog.es.js';
import { SETTINGS_DIALOG_KEYS } from './settings-dialog-keys.js';

function placeholderTokens({ text }: { text: string }) {
  return [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

/**
 * One parity test regardless of how many locales `SETTINGS_DIALOG_DICTIONARIES` grows to -- per-
 * locale test cases must NOT be added here as new languages ship. Adding e.g. French means adding
 * `settings-dialog.fr.ts` plus one property in `dictionaries/index.ts`; this file keeps verifying
 * structure generically across every locale actually present, not re-asserting each language's
 * literal text as its own test case.
 */
describe('settings-dialog dictionaries: cross-locale key parity', () => {
  const locales = Object.keys(SETTINGS_DIALOG_DICTIONARIES);

  it('has more than one locale', () => {
    expect(locales.length).toBeGreaterThan(1);
  });

  it('ships a translation for every accent preset name in every settings locale', () => {
    for (const [locale, dict] of Object.entries(SETTINGS_DIALOG_DICTIONARIES)) {
      for (const { nameKey } of ACCENT_SWATCH_PRESETS) {
        expect(dict?.[nameKey], `${locale} is missing the accent name ${nameKey}`).toBeTruthy();
      }
    }
  });

  it('ship the exact same key set across every locale', () => {
    const referenceKeys = Object.keys(SETTINGS_DIALOG_EN).sort();
    for (const locale of locales) {
      const dict = SETTINGS_DIALOG_DICTIONARIES[locale as keyof typeof SETTINGS_DIALOG_DICTIONARIES]!;
      const keys = Object.keys(dict).sort();
      const missing = referenceKeys.filter((key) => !(key in dict));
      const extra = keys.filter((key) => !(key in SETTINGS_DIALOG_EN));
      expect(missing, `${locale} is missing keys`).toEqual([]);
      expect(extra, `${locale} has extra keys not in EN`).toEqual([]);
    }
  });

  it('has a non-empty translation for every key in every locale', () => {
    for (const locale of locales) {
      const dict = SETTINGS_DIALOG_DICTIONARIES[locale as keyof typeof SETTINGS_DIALOG_DICTIONARIES]!;
      for (const [key, value] of Object.entries(dict)) {
        expect(value.length, `${locale} value for ${JSON.stringify(key)} should not be empty`).toBeGreaterThan(0);
        expect(placeholderTokens({ text: value }), `${locale}: ${key} placeholders`)
          .toEqual(placeholderTokens({ text: SETTINGS_DIALOG_EN[key]! }));
      }
    }
  });

  it('preserves the reviewed live key inventory and insertion order in every locale', () => {
    for (const [locale, dictionary] of Object.entries(SETTINGS_DIALOG_DICTIONARIES)) {
      expect(Object.keys(dictionary!), locale).toEqual(SETTINGS_DIALOG_KEYS);
    }
  });

  it('keeps untranslated terms unchanged in every assembled locale map', () => {
    const keys = ['BYOK', 'https://api.example.com', 'Claude Code', 'Codex', 'Cursor', 'VS Code', 'Antigravity', 'Zed', 'Windsurf'];
    for (const [locale, dictionary] of Object.entries(SETTINGS_DIALOG_DICTIONARIES)) {
      for (const key of keys) expect(dictionary?.[key], `${locale}: ${key}`).toBe(key);
    }
  });

  it('has at least 230 real dictionary entries (guards against an accidental near-empty dictionary)', () => {
    expect(Object.keys(SETTINGS_DIALOG_EN).length).toBeGreaterThanOrEqual(230);
  });

  it('bundles every locale under SETTINGS_DIALOG_DICTIONARIES for direct I18nProvider use', () => {
    expect(SETTINGS_DIALOG_DICTIONARIES.en).toBe(SETTINGS_DIALOG_EN);
    expect(SETTINGS_DIALOG_DICTIONARIES.es).toBe(SETTINGS_DIALOG_ES);
  });

  it('keeps the authored English labels for notification sound IDs', () => {
    expect(Object.fromEntries(Object.entries(SETTINGS_DIALOG_EN).filter(([key]) => key.startsWith('notifications.sound.')))).toEqual({
      'notifications.sound.ding': 'Ding',
      'notifications.sound.chime': 'Chime',
      'notifications.sound.twoToneUp': 'Two-tone up',
      'notifications.sound.pluck': 'Pluck',
      'notifications.sound.buzz': 'Buzz',
      'notifications.sound.twoToneDown': 'Two-tone down',
      'notifications.sound.thud': 'Thud',
    });
  });
});

describe('settings-dialog dictionaries: real translation + fallback behavior', () => {
  function Probe({ tKey }: { tKey: string }) {
    const t = useT();
    return <span data-testid="value">{t(tKey)}</span>;
  }

  it('renders real Spanish copy for a known key when locale is es', () => {
    render(
      <I18nProvider initialLocale="es" dictionaries={SETTINGS_DIALOG_DICTIONARIES}>
        <Probe tKey="Settings" />
      </I18nProvider>,
    );
    expect(screen.getByTestId('value').textContent).toBe('Configuración');
  });

  it('renders the previously-broken notifications sound key as real Spanish copy, not a raw id', () => {
    render(
      <I18nProvider initialLocale="es" dictionaries={SETTINGS_DIALOG_DICTIONARIES}>
        <Probe tKey="notifications.sound.ding" />
      </I18nProvider>,
    );
    const text = screen.getByTestId('value').textContent;
    expect(text).toBe('Timbre');
    expect(text).not.toBe('notifications.sound.ding');
  });

  it('falls back to the English dictionary value (never the raw key) when a key is missing from the active locale', () => {
    const partialEs = { Settings: 'Configuración' }; // deliberately missing 'Language'
    render(
      <I18nProvider
        initialLocale="es"
        fallbackLocale="en"
        dictionaries={{ en: SETTINGS_DIALOG_EN, es: partialEs }}
      >
        <Probe tKey="Language" />
      </I18nProvider>,
    );
    const text = screen.getByTestId('value').textContent;
    expect(text).toBe(SETTINGS_DIALOG_EN.Language);
    expect(text).not.toBe('Language is a raw key'); // sanity: not asserting a nonsense string
    expect(text).not.toBe(''); // never blank
  });

  it('falls back to the raw key only when a key is missing from every dictionary (documents the outer-most fallback, still never blank)', () => {
    render(
      <I18nProvider initialLocale="es" dictionaries={SETTINGS_DIALOG_DICTIONARIES}>
        <Probe tKey="this.key.does.not.exist.anywhere" />
      </I18nProvider>,
    );
    expect(screen.getByTestId('value').textContent).toBe('this.key.does.not.exist.anywhere');
  });
});
