import { describe, expect, it } from 'vitest';
import { ADMIN_LOCALES, LOCALES, LOCALE_NATIVE_LABELS, isRtl, type Locale } from '../index.js';

describe('shared locale inventory', () => {
  it('preserves the 22 canonical codes and native labels in display order', () => {
    expect(LOCALES.map(({ code }) => code)).toEqual([
      'en', 'es', 'id', 'de', 'zh-CN', 'zh-TW', 'pt-BR', 'ru', 'fa', 'ar', 'ja',
      'ko', 'pl', 'hu', 'fr', 'uk', 'tr', 'th', 'it', 'hi', 'ur', 'bn',
    ]);
    expect(ADMIN_LOCALES).toBe(LOCALES);
    for (const { code, label, nativeLabel, rtl } of LOCALES) {
      const locale: Locale = code;
      expect(Intl.getCanonicalLocales(locale)).toEqual([code]);
      expect(label).toBe(nativeLabel);
      expect(LOCALE_NATIVE_LABELS[locale]).toBe(label);
      expect(rtl).toBe(['fa', 'ar', 'ur'].includes(code));
    }
  });

  it.each(['ar', 'AR-eg', 'fa-IR', 'he', 'ur-PK'])('recognizes RTL tag %s', locale => {
    expect(isRtl({ locale })).toBe(true);
  });

  it.each(['en', 'zh-TW', '', 'unknown'])('keeps LTR tag %s', locale => {
    expect(isRtl({ locale })).toBe(false);
  });
});
