import { describe, expect, it } from 'vitest';
import { checkTranslations, hashEnglishSource } from '../translation-check.js';
import { formatTranslationReport } from '../translation-check-report.js';
import { defineTranslationTest } from '../translation-check-testing.js';
import { TRANSLATION_CHECK_COPY } from '../translation-check-copy.js';

describe('translation checks', () => {
  it('accepts complete translations without changing caller data', () => {
    const catalogs = Object.freeze({ en: Object.freeze({ Save: 'Save' }), es: Object.freeze({ Save: 'Guardar' }) });
    expect(checkTranslations({ catalogs })).toEqual({ issues: [] });
  });

  it('reports missing keys even when an entire requested locale is absent', () => {
    expect(checkTranslations({ catalogs: { en: { Save: 'Save' }, es: {} } }, { locales: ['es', 'fr'] })).toEqual({
      issues: [
        { rule: 'missing', locale: 'es', key: 'Save' },
        { rule: 'missing', locale: 'fr', key: 'Save' },
      ],
    });
  });

  it('checks identical values against the English value with locale-specific allowances', () => {
    const catalogs = { en: { Save: 'Save', URL: 'URL' }, es: { Save: 'Save', URL: 'URL' } };
    expect(checkTranslations({ catalogs }, { allowSameAsEnglish: { URL: ['es'], Save: ['fr'] } })).toEqual({
      issues: [{ rule: 'identical', locale: 'es', key: 'Save' }],
    });
  });

  it('compares placeholder sets and reports both removed and added names', () => {
    const catalogs = { en: { 'Hi {name} {n}': 'Hi {name} {n}' }, es: { 'Hi {name} {n}': 'Hola {person} {n}' } };
    expect(checkTranslations({ catalogs })).toEqual({ issues: [{
      rule: 'placeholders', locale: 'es', key: 'Hi {name} {n}', expected: ['n', 'name'], actual: ['n', 'person'],
    }] });
  });

  it('ignores repetition and order but preserves placeholder case', () => {
    expect(checkTranslations({ catalogs: { en: { X: '{name} {n}' }, es: { X: '{n} {name} {name}' } } })).toEqual({ issues: [] });
    expect(checkTranslations({ catalogs: { en: { X: '{name}' }, es: { X: '{Name}' } } }).issues).toEqual([
      { rule: 'placeholders', locale: 'es', key: 'X', expected: ['name'], actual: ['Name'] },
    ]);
  });

  it('detects stale keys using English, never the union of translated keys', () => {
    expect(checkTranslations({ catalogs: { en: { Save: 'Save' }, es: { Save: 'Guardar', Old: 'Viejo' } } })).toEqual({
      issues: [{ rule: 'dead', locale: 'es', key: 'Old' }],
    });
  });

  it('accepts an injected English catalog for dictionaries with no en block', () => {
    expect(checkTranslations({ catalogs: { es: { Save: 'Guardar' } }, english: { Save: 'Save' } })).toEqual({ issues: [] });
    expect(() => checkTranslations({ catalogs: { es: { Save: 'Guardar' } } })).toThrow('english-required');
  });

  it('uses injected English as the authority even if an old en block exists', () => {
    expect(checkTranslations({ catalogs: { en: { Old: 'Old' }, es: { Old: 'Viejo' } }, english: { New: 'New' } })).toEqual({
      issues: [{ rule: 'missing', locale: 'es', key: 'New' }, { rule: 'dead', locale: 'es', key: 'Old' }],
    });
  });

  it('reports blank copy separately from missing copy', () => {
    expect(checkTranslations({ catalogs: { en: { Save: 'Save' }, es: { Save: ' \n\t' } } })).toEqual({
      issues: [{ rule: 'empty', locale: 'es', key: 'Save' }],
    });
  });

  it('checks source hashes only when supplied, including absent hash records', () => {
    const catalogs = { en: { Save: 'Save' }, es: { Save: 'Guardar' }, fr: { Save: 'Enregistrer' } };
    expect(checkTranslations({ catalogs }, { sourceHashes: { es: { Save: hashEnglishSource({ source: 'Save' }) } } })).toEqual({
      issues: [{ rule: 'stale', locale: 'fr', key: 'Save' }],
    });
    expect(checkTranslations({ catalogs }, { locales: ['es'], sourceHashes: { es: { Save: hashEnglishSource({ source: 'Old' }) } } })).toEqual({
      issues: [{ rule: 'stale', locale: 'es', key: 'Save' }],
    });
  });

  it('lets hosts inject an existing source hash algorithm', () => {
    expect(checkTranslations({ catalogs: { en: { Save: 'Save' }, es: { Save: 'Guardar' } } }, {
      sourceHashes: { es: { Save: 'custom:Save' } }, hashSource: ({ source }) => `custom:${source}`,
    })).toEqual({ issues: [] });
  });

  it('pins the default source hash format', () => {
    expect(hashEnglishSource({ source: '' })).toBe('fnv1a32-utf16:811c9dc5');
    expect(hashEnglishSource({ source: 'hello' })).toBe('fnv1a32-utf16:4f9f2cab');
  });

  it('ignores inherited keys and never treats prototype properties as translations or allowances', () => {
    const english = JSON.parse('{"constructor":"constructor"}') as Record<string, string>;
    expect(checkTranslations({ catalogs: { es: {} }, english })).toEqual({ issues: [{ rule: 'missing', locale: 'es', key: 'constructor' }] });
    expect(checkTranslations({ catalogs: { es: english }, english })).toEqual({ issues: [{ rule: 'identical', locale: 'es', key: 'constructor' }] });
    expect(checkTranslations({ catalogs: Object.create({ es: { Save: 'Guardar' } }), english: { Save: 'Save' } }, { locales: ['es'] })).toEqual({
      issues: [{ rule: 'missing', locale: 'es', key: 'Save' }],
    });
  });

  it('deduplicates locale selection and excludes English from translation checks', () => {
    expect(checkTranslations({ catalogs: { en: { Save: 'Save' }, es: { Save: 'Save' } } }, { locales: ['en', 'es', 'es'] })).toEqual({
      issues: [{ rule: 'identical', locale: 'es', key: 'Save' }],
    });
  });

  it('renders plain diagnostic details with escaped keys', () => {
    expect(formatTranslationReport({ report: { issues: [{ rule: 'missing', locale: 'es', key: 'Save\nnow' }] } })).toBe(
      'Translation check: 1\nes :: "Save\\nnow" :: Missing key',
    );
  });

  it('offers an injected Vitest registration in one call', () => {
    const registrations: Array<{ name: string; run: () => void }> = [];
    defineTranslationTest({ it: (name, run) => registrations.push({ name, run }), catalogs: { en: { Save: 'Save' }, es: {} } });
    expect(registrations.map(({ name }) => name)).toEqual(['Translation check']);
    expect(() => registrations[0]!.run()).toThrow('es :: "Save" :: Missing key');
  });

  it('registers a passing test for a valid catalog', () => {
    defineTranslationTest({ it: (_name, run) => expect(run).not.toThrow(), catalogs: { en: { Save: 'Save' }, es: { Save: 'Guardar' } } });
  });

  it('provides complete report copy for English and all 21 translation locales', () => {
    expect(Object.keys(TRANSLATION_CHECK_COPY).sort()).toEqual([
      'en', 'es', 'id', 'de', 'zh-CN', 'zh-TW', 'pt-BR', 'ru', 'fa', 'ar', 'ja', 'ko', 'pl', 'hu', 'fr', 'uk', 'tr', 'th', 'it', 'hi', 'ur', 'bn',
    ].sort());
    for (const [locale, copy] of Object.entries(TRANSLATION_CHECK_COPY)) {
      expect(Object.keys(copy).sort()).toEqual(['title', 'ok', 'error', 'missing', 'identical', 'placeholders', 'dead', 'stale', 'empty'].sort());
      expect(Object.values(copy).every((value) => value.trim().length > 0)).toBe(true);
      expect(formatTranslationReport({ report: { issues: [{ rule: 'missing', locale: 'es', key: 'Save' }] } }, { locale })).toBe(
        `${copy.title}: 1\nes :: "Save" :: ${copy.missing}`,
      );
    }
  });

  it('renders placeholder differences and falls back to English for an unknown report language', () => {
    expect(formatTranslationReport({ report: { issues: [{ rule: 'placeholders', locale: 'fr', key: 'Hi {name}', expected: ['name'], actual: [] }] } }, { locale: 'unknown' })).toBe(
      'Translation check: 1\nfr :: "Hi {name}" :: Placeholder mismatch ["name"] -> []',
    );
  });
});
