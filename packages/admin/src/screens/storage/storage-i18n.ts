import { createDictionaryTranslator } from '@jini-ai/core/text';
import { STORAGE_LOCALE_ROWS } from './storage-i18n.locales.js';

/** Additive presentation copy; existing host-supplied copy and API vocabulary stay intact. */
export const STORAGE_PRESENTATION_KEYS = [
  'Total used', 'Storage breakdown', 'Related screens', 'Automatic cleanup',
  'Files you manage. Remove them from their own screens.',
  'Temporary and rebuildable files cleaned by the automatic policy.',
  'Measured here; managed by the feature that created them.',
  'Preview automatic cleanup before confirming any deletion.',
  'Preview screenshots before deleting them. Newer screenshots are kept.',
  'No files in this category.', 'Loading…', 'Cleaning up…', 'Checking…', 'Deleting…', 'Size unknown',
] as const;

export function buildStoragePresentationDictionary(rows: Record<string, string>): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(rows).map(([locale, row]) => {
    const values = row.split('|');
    if (values.length !== STORAGE_PRESENTATION_KEYS.length) throw new Error(`Storage presentation copy is incomplete for ${locale}`);
    return [locale, Object.fromEntries(STORAGE_PRESENTATION_KEYS.map((key, index) => [key, values[index]!]))];
  }));
}

export const STORAGE_PRESENTATION_DICT = buildStoragePresentationDictionary(STORAGE_LOCALE_ROWS);
export const storageT = createDictionaryTranslator({ featureDictionary: STORAGE_PRESENTATION_DICT });
export type StorageTranslate = (key: string) => string;
export const englishStorageT: StorageTranslate = key => storageT({ locale: 'en', key });
