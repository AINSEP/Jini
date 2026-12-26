import type { ChatDictionary } from './en.js';
import type { CHAT_DICTIONARIES } from './index.js';

// Literal imports give bundlers a separate entry for each locale. Keep the eager
// catalog available to callers that explicitly import all dictionaries.
export const chatDictionaryLoaders = {
  es: () => import('./es.js').then(m => m.ES),
  id: () => import('./id.js').then(m => m.ID),
  de: () => import('./de.js').then(m => m.DE),
  'zh-CN': () => import('./zh-CN.js').then(m => m.ZH_CN),
  'zh-TW': () => import('./zh-TW.js').then(m => m.ZH_TW),
  'pt-BR': () => import('./pt-BR.js').then(m => m.PT_BR),
  ru: () => import('./ru.js').then(m => m.RU),
  fa: () => import('./fa.js').then(m => m.FA),
  ar: () => import('./ar.js').then(m => m.AR),
  ja: () => import('./ja.js').then(m => m.JA),
  ko: () => import('./ko.js').then(m => m.KO),
  pl: () => import('./pl.js').then(m => m.PL),
  hu: () => import('./hu.js').then(m => m.HU),
  fr: () => import('./fr.js').then(m => m.FR),
  uk: () => import('./uk.js').then(m => m.UK),
  tr: () => import('./tr.js').then(m => m.TR),
  th: () => import('./th.js').then(m => m.TH),
  it: () => import('./it.js').then(m => m.IT),
  hi: () => import('./hi.js').then(m => m.HI),
  ur: () => import('./ur.js').then(m => m.UR),
  bn: () => import('./bn.js').then(m => m.BN),
} satisfies Record<Exclude<keyof typeof CHAT_DICTIONARIES, 'en'>, () => Promise<ChatDictionary>>;
