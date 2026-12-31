import { expect, it } from 'vitest';
import { loadAdminLocale } from '../locale.js';
import { ADMIN_COMMON_I18N } from '../../core/i18n-common.js';
import { createPostsDictionary } from '../../posts/posts-i18n/create-posts-dictionary.js';
import { ASSISTANT_DOCK_DICT } from '../../shell/components/AssistantDock/assistant-dock-i18n.js';
import { SHARED_COMPONENTS_DICT } from '../../shell/components/shared-components-i18n.js';

const posts = createPostsDictionary({ commonDictionary: {}, editorFailureDictionary: {} });

it.each(Object.keys(ADMIN_COMMON_I18N))('loads only %s with the same translations', async locale => {
  const data = await loadAdminLocale({ locale });
  expect(data.commonDictionary).toEqual({ [locale]: ADMIN_COMMON_I18N[locale] });
  expect((await data.posts()).dictionary).toEqual({ [locale]: posts.dictionary[locale] });
  const dock = await data.dock({ hostDictionary: {}, settingsDialogKeys: [], settingsDialogDictionaries: {} });
  for (const [key, value] of Object.entries(ASSISTANT_DOCK_DICT[locale]!)) expect(dock.t({ key })).toBe(value);
  const shared = await data.shared();
  for (const [key, value] of Object.entries(SHARED_COMPONENTS_DICT[locale]!)) expect(shared({ locale, key })).toBe(value);
});

it('honors host overrides and uses English for an unavailable locale', async () => {
  const data = await loadAdminLocale({ locale: 'es' });
  const dock = await data.dock({ hostDictionary: { es: { Close: 'Host' } }, settingsDialogKeys: [], settingsDialogDictionaries: {} });
  expect(dock.chatI18n.t('Close')).toBe('Host');
  expect((await data.plugins({ productName: 'Example' })).t({ locale: 'es', key: 'Signed in' })).toBe('Sesión iniciada');
  expect((await data.security({ productName: 'Example' })).t({ locale: 'es', key: 'Cancel' })).toBe('Cancelar');
  const fallback = await loadAdminLocale({ locale: 'unknown' });
  expect((await fallback.shared())({ locale: 'unknown', key: 'Save' })).toBe('Save');
});
