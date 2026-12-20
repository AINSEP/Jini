import catalog from '@jini-ai/plugin-catalog/catalog' with { type: 'json' };
import type { CatalogEntry } from '@jini-ai/plugin-catalog/catalog';
import { expect, expectTypeOf, it } from 'vitest';

it('keeps the JSON import and exposes optional localization on catalog entries', () => {
  expect(Array.isArray(catalog)).toBe(true);
  expectTypeOf(catalog).toEqualTypeOf<CatalogEntry[]>();
  expectTypeOf<CatalogEntry['i18n']>().toEqualTypeOf<Readonly<Record<string, Readonly<Record<string, string>>>> | undefined>();
  expectTypeOf<CatalogEntry['i18nSources']>().toEqualTypeOf<CatalogEntry['i18n']>();
});
