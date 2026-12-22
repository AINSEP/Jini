import { notesEs } from './copy.js';
import {
  notesId, notesDe, notesZhCn, notesZhTw, notesPtBr, notesRu, notesFa, notesAr, notesJa, notesKo, notesPl, notesHu, notesFr, notesUk, notesTr, notesTh, notesIt, notesHi, notesUr, notesBn,
} from './copy-languages.js';

/** Notes and editor texts by locale code. English is the key itself. */
export const notesI18n: Readonly<Record<string, Readonly<Record<keyof typeof notesEs, string>>>> = Object.freeze({
  es: notesEs, id: notesId, de: notesDe, 'zh-CN': notesZhCn, 'zh-TW': notesZhTw, 'pt-BR': notesPtBr, ru: notesRu, fa: notesFa, ar: notesAr, ja: notesJa, ko: notesKo, pl: notesPl, hu: notesHu, fr: notesFr, uk: notesUk, tr: notesTr, th: notesTh, it: notesIt, hi: notesHi, ur: notesUr, bn: notesBn,
});

export {
  notesId, notesDe, notesZhCn, notesZhTw, notesPtBr, notesRu, notesFa, notesAr, notesJa, notesKo, notesPl, notesHu, notesFr, notesUk, notesTr, notesTh, notesIt, notesHi, notesUr, notesBn,
} from './copy-languages.js';
