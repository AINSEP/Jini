type Dictionary = Readonly<Record<string, string>>;

const loaders: Readonly<Partial<Record<string, () => Promise<Dictionary>>>> = {
  'es': () => import('./settings-dialog.es.js').then(module => module.SETTINGS_DIALOG_ES),
  'id': () => import('./settings-dialog.id.js').then(module => module.SETTINGS_DIALOG_ID),
  'de': () => import('./settings-dialog.de.js').then(module => module.SETTINGS_DIALOG_DE),
  'zh-CN': () => import('./settings-dialog.zh-CN.js').then(module => module.SETTINGS_DIALOG_ZH_CN),
  'zh-TW': () => import('./settings-dialog.zh-TW.js').then(module => module.SETTINGS_DIALOG_ZH_TW),
  'pt-BR': () => import('./settings-dialog.pt-BR.js').then(module => module.SETTINGS_DIALOG_PT_BR),
  'ru': () => import('./settings-dialog.ru.js').then(module => module.SETTINGS_DIALOG_RU),
  'fa': () => import('./settings-dialog.fa.js').then(module => module.SETTINGS_DIALOG_FA),
  'ar': () => import('./settings-dialog.ar.js').then(module => module.SETTINGS_DIALOG_AR),
  'ja': () => import('./settings-dialog.ja.js').then(module => module.SETTINGS_DIALOG_JA),
  'ko': () => import('./settings-dialog.ko.js').then(module => module.SETTINGS_DIALOG_KO),
  'pl': () => import('./settings-dialog.pl.js').then(module => module.SETTINGS_DIALOG_PL),
  'hu': () => import('./settings-dialog.hu.js').then(module => module.SETTINGS_DIALOG_HU),
  'fr': () => import('./settings-dialog.fr.js').then(module => module.SETTINGS_DIALOG_FR),
  'uk': () => import('./settings-dialog.uk.js').then(module => module.SETTINGS_DIALOG_UK),
  'tr': () => import('./settings-dialog.tr.js').then(module => module.SETTINGS_DIALOG_TR),
  'th': () => import('./settings-dialog.th.js').then(module => module.SETTINGS_DIALOG_TH),
  'it': () => import('./settings-dialog.it.js').then(module => module.SETTINGS_DIALOG_IT),
  'hi': () => import('./settings-dialog.hi.js').then(module => module.SETTINGS_DIALOG_HI),
  'ur': () => import('./settings-dialog.ur.js').then(module => module.SETTINGS_DIALOG_UR),
  'bn': () => import('./settings-dialog.bn.js').then(module => module.SETTINGS_DIALOG_BN),
};

/** English settings chrome uses its source keys. Other locales load individually. */
export async function loadSettingsChromeDictionary(locale: string): Promise<Dictionary | undefined> {
  const load = Object.hasOwn(loaders, locale) ? loaders[locale] : undefined;
  return load?.();
}
