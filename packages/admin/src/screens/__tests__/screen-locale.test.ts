import { expect, it } from 'vitest';
import { loadScreenLocale } from '../screen-locale.js';
import { createFormsDictionary } from '../forms/create-forms-dictionary.js';
import { createMediaDictionary } from '../media/media-i18n/create-media-dictionary.js';
import { DASHBOARD_DICT } from '../dashboard/dashboard-i18n.js';

const screens = {
  dashboard: DASHBOARD_DICT,
  forms: createFormsDictionary({ commonDictionary: {} }).dictionary,
  media: createMediaDictionary({ commonDictionary: {} }).dictionary,
};
for (const screen of ['dashboard', 'forms', 'media'] as const) {
  it(`loads only the requested ${screen} copy with full parity`, async () => {
    for (const [locale, entries] of Object.entries(screens[screen])) {
      expect((await loadScreenLocale({ screen, locale })).dictionary).toEqual({ [locale]: entries });
    }
    const { t } = await loadScreenLocale({ screen, locale: 'en' });
    expect(t({ locale: 'en', key: 'Dashboard' })).toBe('Dashboard');
  });
}
