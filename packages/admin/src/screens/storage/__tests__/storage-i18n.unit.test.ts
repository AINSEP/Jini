import { expect, it } from 'vitest';
import { buildStoragePresentationDictionary, STORAGE_PRESENTATION_DICT, STORAGE_PRESENTATION_KEYS, storageT } from '../storage-i18n.js';

const LOCALES = ['es', 'id', 'de', 'zh-CN', 'zh-TW', 'pt-BR', 'ru', 'fa', 'ar', 'ja', 'ko', 'pl', 'hu', 'fr', 'uk', 'tr', 'th', 'it', 'hi', 'ur', 'bn'];

it('provides every presentation key in exactly the existing 21 non-English locales', () => {
  expect(Object.keys(STORAGE_PRESENTATION_DICT).sort()).toEqual([...LOCALES].sort());
  for (const locale of LOCALES) {
    expect(Object.keys(STORAGE_PRESENTATION_DICT[locale]!)).toEqual([...STORAGE_PRESENTATION_KEYS]);
    for (const key of STORAGE_PRESENTATION_KEYS) {
      expect(STORAGE_PRESENTATION_DICT[locale]![key]?.trim().length).toBeGreaterThan(0);
      expect(STORAGE_PRESENTATION_DICT[locale]![key]).not.toBe(key);
    }
  }
});

it('resolves translated labels and keeps the English-key fallback', () => {
  expect(storageT({ locale: 'es', key: 'Total used' })).toBe('Total usado');
  expect(storageT({ locale: 'ar', key: 'Automatic cleanup' })).toBe('التنظيف التلقائي');
  expect(storageT({ locale: 'en', key: 'Related screens' })).toBe('Related screens');
});

it('rejects incomplete translation rows instead of silently dropping a label', () => {
  expect(() => buildStoragePresentationDictionary({ es: 'Total usado' })).toThrow('Storage presentation copy is incomplete for es');
});
