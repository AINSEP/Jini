import type { LocaleDictionary } from '../text/dictionary-translator.js';
import { ownValue } from '../text/translation-check-types.js';

export function recordValue({ value }: { value: unknown }): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function stringMapValue({ value }: { value: unknown }): Record<string, string> | undefined {
  const record = recordValue({ value });
  if (!record || !Object.values(record).every((entry) => typeof entry === 'string')) return undefined;
  return record as Record<string, string>;
}

export function catalogValue({ value }: { value: unknown }): LocaleDictionary | undefined {
  const record = recordValue({ value });
  if (!record || !Object.values(record).every((entry) => stringMapValue({ value: entry }) !== undefined)) return undefined;
  return record as LocaleDictionary;
}

export function allowlistValue({ value }: { value: unknown }): Record<string, readonly string[]> | undefined {
  const record = recordValue({ value });
  if (!record || !Object.values(record).every((entry) => Array.isArray(entry) && entry.every((locale) => typeof locale === 'string'))) return undefined;
  return record as Record<string, readonly string[]>;
}

/** Recognize dictionaries and translator.dictionary without invoking arbitrary host factories. */
export function exportedCatalogs({ module }: { module: Record<string, unknown> }): Array<{ name: string; catalogs: LocaleDictionary }> {
  const found: Array<{ name: string; catalogs: LocaleDictionary }> = [];
  const seen = new Set<unknown>();
  for (const [name, exported] of Object.entries(module).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const value = recordValue({ value: dictionaryValue({ exported }) });
    if (!value || !Object.keys(value).length) continue;
    if (!Object.keys(value).every((key) => /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(key))) continue;
    const catalogs = catalogValue({ value });
    if (!catalogs) throw new Error(`invalid-catalog: ${name}`);
    if (!seen.has(value)) found.push({ name, catalogs });
    seen.add(value);
  }
  return found;
}

function dictionaryValue({ exported }: { exported: unknown }): unknown {
  if ((typeof exported === 'function' || recordValue({ value: exported })) && Object.hasOwn(exported as object, 'dictionary')) {
    return Reflect.get(exported as object, 'dictionary') as unknown;
  }
  return exported;
}

export function manifestValue<T>(
  { manifest, id, parse }: { manifest: unknown; id: string; parse: (required: { value: unknown }) => T | undefined },
): T | undefined {
  if (manifest === undefined) return undefined;
  const record = recordValue({ value: manifest });
  if (!record) throw new Error('invalid-manifest');
  const value = ownValue({ record, key: id });
  if (value === undefined) throw new Error(`manifest-entry-required: ${id}`);
  const parsed = parse({ value });
  if (parsed === undefined) throw new Error(`invalid-manifest-entry: ${id}`);
  return parsed;
}
