import { createContext } from 'react';
import type { EditorTranslate } from './presentation-types.js';

/** Fills the {names} in a key. WordProcessor also runs it on the host's translation, so a host may leave them in. */
export const english: EditorTranslate = (key, vars) => key.replace(/\{(\w+)\}/gu, (token, name: string) => String(vars?.[name] ?? token));

export const EditorCopy = createContext<EditorTranslate>(english);
