import { describe, expect, it } from 'vitest';
import { createStandaloneTranslate } from '../index.js';

describe('createStandaloneTranslate', () => {
  it('reads the current locale on every call and preserves empty translations', () => {
    let locale = 'es';
    const t = createStandaloneTranslate({
      dictionaries: { es: { greeting: 'Hola {name}', empty: '' }, en: { greeting: 'Hi {name}', empty: 'Text' } },
      getLocale: () => locale,
    });
    expect(t('greeting', { name: 'Sam' })).toBe('Hola Sam');
    expect(t('empty')).toBe('');
    locale = 'en';
    expect(t('greeting', { name: 'Sam' })).toBe('Hi Sam');
  });

  it('falls back per key to English and then to the key, interpolating both', () => {
    const t = createStandaloneTranslate({
      dictionaries: { es: {}, en: { count: '{count} items for {name}' } },
      getLocale: () => 'es',
    });
    expect(t('count', { count: 0 })).toBe('0 items for {name}');
    expect(t('Hello {name}', { name: '' })).toBe('Hello ');
    expect(t('count')).toBe('{count} items for {name}');
  });

  it('uses the configured fallback for an unsupported locale and ignores inherited entries', () => {
    const t = createStandaloneTranslate({
      dictionaries: { en: { greeting: 'Hi' }, fr: { greeting: 'Salut' } },
      fallbackLocale: 'fr',
      getLocale: () => 'constructor',
    });
    expect(t('greeting')).toBe('Salut');
    expect(t('toString')).toBe('toString');
  });
});
