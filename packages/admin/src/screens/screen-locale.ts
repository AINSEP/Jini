import { screens as moreScreens } from "../screen-copy/loaders.js";
import { createDictionaryTranslator, mergeLocaleOverlays, type LocaleDictionary } from '@jini-ai/core/text';

type Copy = Record<string, string>;
type Loader = () => Promise<{ copy: Copy }>;

const forms: Record<string, Loader> = {
  "es": () => import("../screen-copy/forms/es.js"),
  "id": () => import("../screen-copy/forms/id.js"),
  "de": () => import("../screen-copy/forms/de.js"),
  "zh-CN": () => import("../screen-copy/forms/zh-CN.js"),
  "zh-TW": () => import("../screen-copy/forms/zh-TW.js"),
  "pt-BR": () => import("../screen-copy/forms/pt-BR.js"),
  "ru": () => import("../screen-copy/forms/ru.js"),
  "fa": () => import("../screen-copy/forms/fa.js"),
  "ar": () => import("../screen-copy/forms/ar.js"),
  "ja": () => import("../screen-copy/forms/ja.js"),
  "ko": () => import("../screen-copy/forms/ko.js"),
  "pl": () => import("../screen-copy/forms/pl.js"),
  "hu": () => import("../screen-copy/forms/hu.js"),
  "fr": () => import("../screen-copy/forms/fr.js"),
  "uk": () => import("../screen-copy/forms/uk.js"),
  "tr": () => import("../screen-copy/forms/tr.js"),
  "th": () => import("../screen-copy/forms/th.js"),
  "it": () => import("../screen-copy/forms/it.js"),
  "hi": () => import("../screen-copy/forms/hi.js"),
  "ur": () => import("../screen-copy/forms/ur.js"),
  "bn": () => import("../screen-copy/forms/bn.js"),
};

const media: Record<string, Loader> = {
  "es": () => import("../screen-copy/media/es.js"),
  "id": () => import("../screen-copy/media/id.js"),
  "de": () => import("../screen-copy/media/de.js"),
  "zh-CN": () => import("../screen-copy/media/zh-CN.js"),
  "zh-TW": () => import("../screen-copy/media/zh-TW.js"),
  "pt-BR": () => import("../screen-copy/media/pt-BR.js"),
  "ru": () => import("../screen-copy/media/ru.js"),
  "fa": () => import("../screen-copy/media/fa.js"),
  "ar": () => import("../screen-copy/media/ar.js"),
  "ja": () => import("../screen-copy/media/ja.js"),
  "ko": () => import("../screen-copy/media/ko.js"),
  "pl": () => import("../screen-copy/media/pl.js"),
  "hu": () => import("../screen-copy/media/hu.js"),
  "fr": () => import("../screen-copy/media/fr.js"),
  "uk": () => import("../screen-copy/media/uk.js"),
  "tr": () => import("../screen-copy/media/tr.js"),
  "th": () => import("../screen-copy/media/th.js"),
  "it": () => import("../screen-copy/media/it.js"),
  "hi": () => import("../screen-copy/media/hi.js"),
  "ur": () => import("../screen-copy/media/ur.js"),
  "bn": () => import("../screen-copy/media/bn.js"),
};

const dashboard: Record<string, Loader> = {
  "es": () => import("../screen-copy/dashboard/es.js"),
  "id": () => import("../screen-copy/dashboard/id.js"),
  "de": () => import("../screen-copy/dashboard/de.js"),
  "zh-CN": () => import("../screen-copy/dashboard/zh-CN.js"),
  "zh-TW": () => import("../screen-copy/dashboard/zh-TW.js"),
  "pt-BR": () => import("../screen-copy/dashboard/pt-BR.js"),
  "ru": () => import("../screen-copy/dashboard/ru.js"),
  "fa": () => import("../screen-copy/dashboard/fa.js"),
  "ar": () => import("../screen-copy/dashboard/ar.js"),
  "ja": () => import("../screen-copy/dashboard/ja.js"),
  "ko": () => import("../screen-copy/dashboard/ko.js"),
  "pl": () => import("../screen-copy/dashboard/pl.js"),
  "hu": () => import("../screen-copy/dashboard/hu.js"),
  "fr": () => import("../screen-copy/dashboard/fr.js"),
  "uk": () => import("../screen-copy/dashboard/uk.js"),
  "tr": () => import("../screen-copy/dashboard/tr.js"),
  "th": () => import("../screen-copy/dashboard/th.js"),
  "it": () => import("../screen-copy/dashboard/it.js"),
  "hi": () => import("../screen-copy/dashboard/hi.js"),
  "ur": () => import("../screen-copy/dashboard/ur.js"),
  "bn": () => import("../screen-copy/dashboard/bn.js"),
};

const screens = {
  forms: async () => ({ loaders: forms }),
  media: async () => ({ loaders: media }),
  dashboard: async () => ({ loaders: dashboard }),
  ...moreScreens,
};

async function selected(screen: keyof typeof screens, locale: string) {
  if (locale === 'en') return;
  const { loaders }: { loaders: Record<string, Loader> } = await screens[screen]();
  if (!Object.hasOwn(loaders, locale)) return;
  return (await loaders[locale]?.())?.copy;
}

/** Await before mounting. English source sentences remain available offline. */
export async function loadScreenLocale({ screen, locale, commonDictionary = {}, productEntries = {} }: {
  screen: keyof typeof screens;
  locale: string;
  commonDictionary?: LocaleDictionary;
  productEntries?: LocaleDictionary;
}, _options = {}) {
  const copy = await selected(screen, locale).catch(() => undefined);
  const dictionary = mergeLocaleOverlays({ base: copy ? { [locale]: copy } : {} }, { overlays: [productEntries] });
  return { dictionary, t: createDictionaryTranslator({ featureDictionary: dictionary }, { commonDictionary }) };
}
