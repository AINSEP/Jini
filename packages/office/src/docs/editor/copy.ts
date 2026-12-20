import { createContext } from 'react';
import type { EditorTranslate } from './presentation-types.js';

export const EditorCopy = createContext<EditorTranslate>(text => text);
