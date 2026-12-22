import type { ComponentPropsWithRef, ComponentType, ReactNode } from 'react';
import type { EditorImageSource } from '../../docs/tiptap.js';
import type { LeaveSavePort } from '../../slides/react/ports.js';
import type { NoteLink, NotesOperations, SourceRef } from '../wire.js';

export type Translate = (message: string, parameters?: Record<string, string | number>) => string;
type ContextEntity = { kind: 'note'; id: string; title: string; revision: number };

/**
 * `onLeaveSave` gets an empty `id` for a note that was never stored. The text of a failed save is kept
 * for the same `bridge` object, even after `NotesPage` is gone, and shown when the page is opened again.
 */
export type NotesUi = LeaveSavePort & {
  useT: () => Translate;
  useI18n: () => { locale: string; t: Translate };
  useNotesRead: <T>(input: { bridge: NotesOperations; read: () => Promise<T>; live?: boolean }) =>
    { value?: T; error?: string } | undefined;
  useImageSource: (input: { bridge: NotesOperations | undefined }) => EditorImageSource | undefined;
  RichTextEditor: ComponentType<{
    initialMarkdown: string; onChange: (input: { markdown: string }) => void;
    label: string; imageSource?: EditorImageSource | undefined; translate: Translate;
    icon: NotesUi['Glyph'];
  }>;
  useRecordId: (input: { route: string }) => string | undefined;
  mutateNote: NotesOperations['mutate'];
  editTaskDraft: NotesOperations['editTaskDraft'];
  notesError: (input: { error: unknown }) => string;
  copySource: (input: { source: SourceRef }) => Promise<{ copied: boolean; reference: string }>;
  linkHref: (link: NoteLink | SourceRef) => string;
  navigate: (href: string) => void;
  pageEntity: (entity: ContextEntity, selected?: boolean) => Record<string, string>;
  Glyph: (props: { name: string; size?: number }) => ReactNode;
  IconButton: ComponentType<Omit<ComponentPropsWithRef<'button'>, 'type'> & { icon: string; label: string }>;
  EmptyState: ComponentType<{ title: string; hint?: string; action?: ReactNode }>;
  PageHeading: ComponentType<{ title: string; actions?: ReactNode }>;
  PageDialog: ComponentType<{ title: string; close: () => void; children: ReactNode }>;
  WorkspaceConfirmation: ComponentType<{
    title: string; body: ReactNode; cancelLabel: string; confirmLabel: string; tone: 'danger'; pending: boolean;
    onCancel: () => void; onConfirm: () => Promise<void>;
  }>;
};
