import { z } from 'zod';

export const noteId = z.uuid();
export const noteLink = z.strictObject({ kind: z.enum(['note', 'task', 'pdf', 'document']), id: noteId });
export const noteBody = z.string().max(120_000);
export const noteDraft = z.strictObject({
  title: z.string().trim().min(1).max(160),
  body: noteBody,
  tags: z.array(z.string().trim().min(1).max(48)).max(30),
  links: z.array(noteLink).max(40),
});
export const noteQuery = z.strictObject({ query: z.string().trim().max(240) });
export const noteUpdate = noteDraft.extend({ id: noteId, revision: z.number().int().positive() });
export type NoteDraft = z.infer<typeof noteDraft>;
export type NoteLink = z.infer<typeof noteLink>;
export type Note = NoteDraft & { id: string; revision: number; updatedAt: number };
export type NoteSummary = Pick<Note, 'id' | 'title' | 'tags' | 'updatedAt' | 'revision'>;
export type NotePage = { notes: NoteSummary[]; truncated: boolean };

export const documentSourceRef = noteLink.extend({ kind: z.enum(['pdf', 'document', 'note']) });
export const sourceRef = documentSourceRef.extend({ kind: z.enum(['pdf', 'document', 'note', 'library']) });
export type SourceRef = z.infer<typeof sourceRef>;
export type DocumentSourceRef = z.infer<typeof documentSourceRef>;
const prefixes: Record<SourceRef['kind'], string> = { pdf: 'PDF', document: 'DOC', note: 'NOTE', library: 'LIB' };
export const sourceReference = ({ kind, id }: SourceRef) => `${prefixes[kind]}:${id}`;

export type LinkOption = NoteLink & { title: string };
export type LibraryEntry = DocumentSourceRef & { title: string; image: boolean; format: string; shared?: boolean };
export type NotesLibraryPreview = { title: string; text: string; truncated: boolean; markdown: boolean };
export const notesMutation = z.discriminatedUnion('operation', [
  noteDraft.extend({ operation: z.literal('create') }),
  noteUpdate.extend({ operation: z.literal('update') }),
  z.strictObject({ operation: z.literal('remove'), id: noteId, revision: z.number().int().positive() }),
]);
export type NotesMutation = z.infer<typeof notesMutation>;
export const editTaskDraftInput = z.strictObject({
  id: noteId, expected: z.string().max(16_000), content: z.string().trim().min(1).max(16_000),
});

export interface NotesOperations {
  search(input: { query: string }): Promise<NotePage>;
  get(input: { id: string }): Promise<Note>;
  mutate(input: NotesMutation): Promise<Note | null>;
  links(input: { query: string }): Promise<LinkOption[]>;
  backlinks(input: NoteLink): Promise<NoteSummary[]>;
  listLibrary(input: { query: string }): Promise<LibraryEntry[]>;
  image(input: { id: string }): Promise<string>;
  editTaskDraft(input: z.infer<typeof editTaskDraftInput>): Promise<void>;
  onChanged(input: { listener: () => void }): () => void;
}

/** Office and Chat can read notes without access to their storage or write API. */
export interface OfficeNotesReader {
  get(input: { id: string }): Note;
  find(input: { query: string }): NotePage;
}
