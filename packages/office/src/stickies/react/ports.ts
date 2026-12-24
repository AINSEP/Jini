import type { Translate } from '../../notes/react/ports.js';
import type { ComponentPropsWithRef, ComponentType, ReactNode } from 'react';
import type { StickyNote, StickiesPage, stickyCreateInput, stickyId, stickyMoveInput, stickyPatch, stickyWindowBounds } from '../wire.js';
import type { z } from 'zod';

type StickyOperations = {
  'stickies.list': [{ query?: string }, StickiesPage];
  'stickies.create': [z.input<typeof stickyCreateInput>, StickyNote];
  'stickies.update': [z.input<typeof stickyPatch>, StickyNote];
  'stickies.move': [z.input<typeof stickyMoveInput>, StickyNote];
  'stickies.pin': [z.input<typeof stickyWindowBounds>, StickyNote];
  'stickies.unpin': [z.input<typeof stickyId>, StickyNote];
  'stickies.delete': [z.input<typeof stickyId>, null];
  'stickies.to_todo': [z.input<typeof stickyId>, { id: string; noteId: string }];
  'task.open': [{ id: string }, { href: string }];
};

export type StickyEvents = { onChanged: (input: { listener: () => void }) => () => void };
export type StickyEditorUi = {
  useT: () => Translate;
  IconButton: ComponentType<ComponentPropsWithRef<'button'> & { label: string; icon: string }>;
  describeFailure: (error: unknown) => string;
  /** Most characters the text box takes, to match the store's limit. No limit by default. */
  maxTextLength?: number | undefined;
  draftControl?: (control: 'text' | 'discard', note: StickyNote, label: string) => Record<string, string | boolean>;
};
export type StickyReadUi = {
  useNotesRead: <T>(input: { bridge?: StickyEvents | undefined; read: () => Promise<T> }) => { value?: T; error?: string | undefined } | undefined;
};
export type StickySearchUi = StickyReadUi & {
  useT: () => Translate;
  invoke: <K extends keyof StickyOperations>(id: K, input: StickyOperations[K][0]) => Promise<StickyOperations[K][1]>;
  events?: StickyEvents;
};
export type StickyBoardUi = StickyEditorUi & StickySearchUi & {
  navigate: (hash: string) => void;
  /** `false` hides the To-do conversion for hosts without tasks. */
  tasksAvailable?: boolean | undefined;
  /** Host classes added to the board's two styled buttons: "New sticky" and the drag handle. */
  buttonClassNames?: { create?: string | undefined; handle?: string | undefined } | undefined;
  EmptyState: ComponentType<{ title: string; hint?: string }>;
  WorkspaceConfirmation: ComponentType<{ title: string; body: ReactNode; confirmLabel: string;
    onCancel: () => void; onConfirm: () => Promise<void> }>;
  useTaskAction: () => { run: (input: { work: () => Promise<void> }) => void; busy: boolean; error: string };
};
export type StickyWindowPort = {
  read: () => Promise<StickyNote>;
  save: (input: { text: string; revision: number }) => Promise<StickyNote>;
  unpin: () => Promise<unknown>;
  onChanged: (listener: () => void) => () => void;
};
