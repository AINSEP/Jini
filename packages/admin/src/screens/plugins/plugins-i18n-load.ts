import { createDictionaryTranslator, type DictionaryTranslator, type LocaleDictionary } from '@jini-ai/core/text';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { bindDictionaryNames } from '../../core/bind-dictionary-names.js';

const loaders: Readonly<Partial<Record<string, () => Promise<LocaleDictionary>>>> = {
  'es': () => import('./i18n/plugins-dict-1.js').then(module => module.PLUGINS_DICT_PART_1),
  'id': () => import('./i18n/plugins-dict-2.js').then(module => module.PLUGINS_DICT_PART_2),
  'de': () => import('./i18n/plugins-dict-3.js').then(module => module.PLUGINS_DICT_PART_3),
  'zh-CN': () => import('./i18n/plugins-dict-4.js').then(module => module.PLUGINS_DICT_PART_4),
  'zh-TW': () => import('./i18n/plugins-dict-5.js').then(module => module.PLUGINS_DICT_PART_5),
  'pt-BR': () => import('./i18n/plugins-dict-6.js').then(module => module.PLUGINS_DICT_PART_6),
  'ru': () => import('./i18n/plugins-dict-7.js').then(module => module.PLUGINS_DICT_PART_7),
  'fa': () => import('./i18n/plugins-dict-8.js').then(module => module.PLUGINS_DICT_PART_8),
  'ar': () => import('./i18n/plugins-dict-9.js').then(module => module.PLUGINS_DICT_PART_9),
  'ja': () => import('./i18n/plugins-dict-10.js').then(module => module.PLUGINS_DICT_PART_10),
  'ko': () => import('./i18n/plugins-dict-11.js').then(module => module.PLUGINS_DICT_PART_11),
  'pl': () => import('./i18n/plugins-dict-12.js').then(module => module.PLUGINS_DICT_PART_12),
  'hu': () => import('./i18n/plugins-dict-13.js').then(module => module.PLUGINS_DICT_PART_13),
  'fr': () => import('./i18n/plugins-dict-14.js').then(module => module.PLUGINS_DICT_PART_14),
  'uk': () => import('./i18n/plugins-dict-15.js').then(module => module.PLUGINS_DICT_PART_15),
  'tr': () => import('./i18n/plugins-dict-16.js').then(module => module.PLUGINS_DICT_PART_16),
  'th': () => import('./i18n/plugins-dict-17.js').then(module => module.PLUGINS_DICT_PART_17),
  'it': () => import('./i18n/plugins-dict-18.js').then(module => module.PLUGINS_DICT_PART_18),
  'hi': () => import('./i18n/plugins-dict-19.js').then(module => module.PLUGINS_DICT_PART_19),
  'ur': () => import('./i18n/plugins-dict-20.js').then(module => module.PLUGINS_DICT_PART_20),
  'bn': () => import('./i18n/plugins-dict-21.js').then(module => module.PLUGINS_DICT_PART_21),
};

/** Build the plugin screen translator for the selected locale as part of loading the screen. */
export async function loadPluginsDictionary({ locale, commonDictionary, productName }: {
  locale: string; commonDictionary: LocaleDictionary; productName: string;
}): Promise<{ t: DictionaryTranslator }> {
  const load = Object.hasOwn(loaders, locale) ? loaders[locale] : undefined;
  // English uses source keys. Keep the common dictionary when an optional locale chunk fails.
  const dictionary = load === undefined ? {} : await orFallback({
    work: load, fallback: {}, step: 'Load the plugin locale',
  }, { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
  const featureDictionary = bindDictionaryNames({ dictionary, names: { productName } });
  return { t: createDictionaryTranslator({ featureDictionary }, { commonDictionary }) };
}
