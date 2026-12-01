import { describe, expect, it } from 'vitest';
import { resolveSystemLocale } from '../locale.js';
import { resolveSystemLocale as resolveCoreSystemLocale } from '../../../core.js';

describe('resolveSystemLocale', () => {
  const supported = ['en', 'fr', 'zh-CN', 'zh-TW', 'pt-BR'];

  it('pt-PT uses the available Portuguese dictionary through the framework-free entry point', () => {
    expect(resolveCoreSystemLocale({ languages: ['pt-PT'], supportedLocales: supported }, {})).toBe('pt-BR');
  });

  it('returns an exact case-insensitive match', () => {
    expect(resolveSystemLocale({ languages: ['FR'], supportedLocales: supported })).toBe('fr');
    expect(resolveSystemLocale({ languages: ['pt-br'], supportedLocales: supported })).toBe('pt-BR');
  });

  it('resolves a bare base-language tag to the matching supported locale', () => {
    expect(resolveSystemLocale({ languages: ['en-GB'], supportedLocales: supported })).toBe('en');
  });

  it('resolves Chinese script/region signals to simplified vs traditional', () => {
    expect(resolveSystemLocale({ languages: ['zh-Hant'], supportedLocales: supported })).toBe('zh-TW');
    expect(resolveSystemLocale({ languages: ['zh-TW'], supportedLocales: supported })).toBe('zh-TW');
    expect(resolveSystemLocale({ languages: ['zh-HK'], supportedLocales: supported })).toBe('zh-TW');
    expect(resolveSystemLocale({ languages: ['zh'], supportedLocales: supported })).toBe('zh-CN');
    expect(resolveSystemLocale({ languages: ['zh-SG'], supportedLocales: supported })).toBe('zh-CN');
  });

  it('does not resolve the Chinese special-case to an unsupported candidate', () => {
    expect(resolveSystemLocale({ languages: ['zh-Hant'], supportedLocales: ['en', 'zh-CN'] })).toBe('zh-CN');
  });

  it('falls through a list of preferred languages in order', () => {
    expect(resolveSystemLocale({ languages: ['xx', 'de', 'fr'], supportedLocales: supported })).toBe('fr');
  });

  it('skips blank entries without throwing', () => {
    expect(resolveSystemLocale({ languages: ['', '  ', 'fr'], supportedLocales: supported })).toBe('fr');
  });

  it('returns null when nothing matches', () => {
    expect(resolveSystemLocale({ languages: ['xx', 'yy'], supportedLocales: supported })).toBeNull();
  });

  it('returns null for an empty language list', () => {
    expect(resolveSystemLocale({ languages: [], supportedLocales: supported })).toBeNull();
  });
});
