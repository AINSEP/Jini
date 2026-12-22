import type { notesEs } from '../copy.js';

export type NotesCopy = Readonly<Record<keyof typeof notesEs, string>>;
