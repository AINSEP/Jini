import { describe, expect, it } from 'vitest';
import { createDictionaryTranslator } from '../index.js';
const common = { es: { Save: 'Guardar' } };
describe('injected dictionaries', () => {
  it('exposes the caller dictionary so untranslated copy cannot hide behind fallback', () => {
    const dictionary = { es: {} };
    const translate = createDictionaryTranslator({ featureDictionary: dictionary }, { commonDictionary: common });
    expect(translate({ locale: 'es', key: 'Save' })).toBe('Guardar');
    expect(translate.dictionary).toBe(dictionary);
    expect(translate.dictionary.es).toEqual({});
  });
  it('prefers feature copy', () => expect(createDictionaryTranslator({ featureDictionary: { es: { Save: 'Guardar todo' } } }, { commonDictionary: common })({ locale: 'es', key: 'Save' })).toBe('Guardar todo'));
  it('falls back to caller common copy', () => expect(createDictionaryTranslator({ featureDictionary: { es: {} } }, { commonDictionary: common })({ locale: 'es', key: 'Save' })).toBe('Guardar'));
  it('falls back to the source key', () => expect(createDictionaryTranslator({ featureDictionary: { es: {} } }, { commonDictionary: common })({ locale: 'es', key: 'unknown' })).toBe('unknown'));
  it('falls back for an unsupported locale', () => expect(createDictionaryTranslator({ featureDictionary: { es: { Save: 'Guardar' } } }, { commonDictionary: common })({ locale: 'xx', key: 'Save' })).toBe('Save'));
  it('needs no common dictionary', () => expect(createDictionaryTranslator({ featureDictionary: {} })({ locale: 'en', key: 'Save' })).toBe('Save'));
  it('does not translate through prototype properties', () => expect(createDictionaryTranslator({ featureDictionary: {} })({ locale: 'constructor', key: 'name' })).toBe('name'));
});

describe('explicit locale fallback', () => {
  it('falls back per key, checking common after feature within each exact tag', () => {
    const translate = createDictionaryTranslator({
      featureDictionary: {
        'pt-BR': { close: 'Fechar', cancel: '' },
        pt: { save: 'Salvar', open: 'Abrir', cancel: 'Cancelar' },
        en: { open: 'Open', help: 'Help' },
      },
    }, {
      commonDictionary: { 'pt-BR': { save: 'Salvar agora' }, pt: { open: 'Abrir arquivo', print: 'Imprimir' } },
      fallbackLocales: ['pt', 'en'],
    });
    expect(translate({ locale: 'pt-BR', key: 'close' })).toBe('Fechar');
    expect(translate({ locale: 'pt-BR', key: 'cancel' })).toBe('');
    expect(translate({ locale: 'pt-BR', key: 'save' })).toBe('Salvar agora');
    expect(translate({ locale: 'pt-BR', key: 'open' })).toBe('Abrir');
    expect(translate({ locale: 'pt-BR', key: 'print' })).toBe('Imprimir');
    expect(translate({ locale: 'pt-BR', key: 'help' })).toBe('Help');
    expect(translate({ locale: 'PT-BR', key: 'save' })).toBe('Salvar');
  });

  it('visits each tag once in the order supplied and has no default fallback locale', () => {
    const visited: string[] = [];
    const featureDictionary = {
      get fr() { visited.push('fr'); return {}; },
      get es() { visited.push('es'); return {}; },
      en: { save: 'Save' },
    };
    const translate = createDictionaryTranslator({ featureDictionary }, { fallbackLocales: ['fr', 'es', 'fr', 'es', 'en'] });
    expect(translate({ locale: 'fr', key: 'save' })).toBe('Save');
    expect(visited).toEqual(['fr', 'es']);
    expect(translate.dictionary).toBe(featureDictionary);
    expect(createDictionaryTranslator({ featureDictionary })({ locale: 'fr', key: 'save' })).toBe('save');
  });

  it('interpolates the selected template or source key once, using only own values', () => {
    const translate = createDictionaryTranslator({
      featureDictionary: {
        en: { msg: '{count}|{blank}|{next}|{constructor}|{__proto__}|{missing}' },
      },
    }, { fallbackLocales: ['en'] });
    const vars = Object.assign(Object.create({ count: 5, missing: 'inherited' }), {
      count: 0, blank: '', next: '{count}', constructor: 'own',
    });
    Object.defineProperty(vars, '__proto__', { value: 'literal' });
    expect(translate({ locale: 'fr', key: 'msg', vars })).toBe('0||{count}|own|literal|{missing}');
    expect(translate({ locale: 'fr', key: 'Count {count} {constructor} {__proto__}', vars: { count: 0 } }))
      .toBe('Count 0 {constructor} {__proto__}');
    expect(translate({ locale: 'fr', key: 'msg' })).toBe('{count}|{blank}|{next}|{constructor}|{__proto__}|{missing}');
  });

  it('accepts own prototype-named dictionary entries and ignores inherited entries', () => {
    const featureDictionary = Object.setPrototypeOf({
      ['__proto__']: { constructor: 'own constructor', ['__proto__']: 'own proto' },
      en: Object.assign(Object.create({ prototype: 'inherited key' }), { save: 'Save' }),
    }, { xx: { save: 'inherited locale' } });
    const translate = createDictionaryTranslator({ featureDictionary }, { fallbackLocales: ['en'] });
    expect(translate({ locale: 'xx', key: 'save' })).toBe('Save');
    expect(translate({ locale: 'xx', key: 'prototype' })).toBe('prototype');
    expect(translate({ locale: 'xx', key: 'constructor' })).toBe('constructor');
    expect(translate({ locale: '__proto__', key: 'constructor' })).toBe('own constructor');
    expect(translate({ locale: '__proto__', key: '__proto__' })).toBe('own proto');
  });
});
