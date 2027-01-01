import { orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createDictionaryTranslator, type LocaleDictionary } from '@jini-ai/core/text';
import { commonLoaders } from './common.js';
import { COMMON_EXTRA_KEYS } from './common-keys.js';
import { KEYS } from './skills-keys.js';
import { skillsLoaders } from './skills.js';

export async function selected<T>(loaders: Record<string, () => Promise<T>>, locale: string): Promise<T | undefined> {
  const load = Object.hasOwn(loaders, locale) ? loaders[locale] : undefined;
  if (!load) return undefined;
  return orFallback<T | undefined>({
    work: load, fallback: undefined, step: 'Load admin translations',
  }, { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
}

function row(keys: readonly string[], values: readonly string[]): Record<string, string> {
  return Object.fromEntries(keys.map((key, index) => [key, values[index]!]));
}

type Common = {
  BASE_COMMON_I18N: Record<string, string>;
  COMMON_EXTRA_VALUES: readonly string[];
  BUILT_IN_I18N: string;
  DRAFT_RECOVERY_I18N: Record<string, string>;
  CODE_WRAP_I18N: Record<string, string>;
  LEAVE_GUARD_I18N: Record<string, string>;
  LOAD_FAILURE_I18N: Record<string, string>;
  EDITOR_AND_WIDGET_I18N: Record<string, string>;
};

export async function commonCopy(locale: string): Promise<LocaleDictionary> {
  const copy = await selected<Common>(commonLoaders, locale);
  if (!copy) return {};
  return { [locale]: {
    ...copy.BASE_COMMON_I18N, 'Built-in': copy.BUILT_IN_I18N, ...copy.DRAFT_RECOVERY_I18N,
    ...copy.CODE_WRAP_I18N, ...copy.LEAVE_GUARD_I18N, ...copy.LOAD_FAILURE_I18N,
    ...copy.EDITOR_AND_WIDGET_I18N, ...row(COMMON_EXTRA_KEYS, copy.COMMON_EXTRA_VALUES),
  } };
}

export async function skillsCopy(locale: string) {
  const [commonDictionary, copy] = await Promise.all([commonCopy(locale), selected<{ ROWS: readonly string[]; SKILLS_DICT: Record<string, string> }>(skillsLoaders, locale)]);
  const featureDictionary = copy ? { [locale]: { ...row(KEYS, copy.ROWS), ...copy.SKILLS_DICT } } : {};
  return createDictionaryTranslator({ featureDictionary }, { commonDictionary });
}
