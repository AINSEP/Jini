import { noteQuery } from '../core/note-search.js';
import { z } from 'zod';

export const stickyColor = z.enum(['yellow', 'green', 'blue', 'pink', 'gray']);
export const stickyTextLimit = 4_000;
export const stickyBounds = z.strictObject({
  x: z.number().int(), y: z.number().int(),
  width: z.number().int().positive(), height: z.number().int().positive(),
});
export const stickyMetadata = z.strictObject({
  color: stickyColor, order: z.number().int().nonnegative(), pinned: z.boolean(),
  bounds: stickyBounds.optional(),
});
export type StickyBounds = z.infer<typeof stickyBounds>;
export type StickyMetadata = z.infer<typeof stickyMetadata>;
export const stickyNote = stickyMetadata.extend({ id: z.uuid(), title: z.string(), text: z.string(), revision: z.number().int().positive() });
export type StickyNote = z.infer<typeof stickyNote>;

export const stickyId = z.strictObject({ id: z.uuid() });
export const stickyText = z.string().max(stickyTextLimit);
export const stickyEdit = z.strictObject({ text: stickyText, revision: z.number().int().positive() });

export const stickiesPage = z.strictObject({ items: z.array(stickyNote), total: z.number().int().nonnegative(), desktopAvailable: z.boolean() });
export type StickiesPage = z.infer<typeof stickiesPage>;

export type StickyWindowBridge = {
  read: () => Promise<StickyNote>;
  edit: (input: z.infer<typeof stickyEdit>) => Promise<StickyNote>;
  close: () => Promise<unknown>;
  onChanged: (listener: () => void) => () => void;
};

export const stickyWindowBounds = stickyId.extend({ bounds: stickyBounds.optional() });
export const stickyPatch = stickyId.extend({
  text: stickyText.optional(), revision: stickyEdit.shape.revision.optional(), color: stickyColor.optional(),
}).refine(({ text, revision, color }) => (text !== undefined || color !== undefined) && (text === undefined || revision !== undefined),
  'Supply a color or text with the current revision.');

export const stickiesListInput = z.strictObject({
  ...noteQuery.partial().shape, ...stickyId.partial().shape, offset: z.number().int().nonnegative().optional(),
});
export const stickyCreateInput = z.strictObject({ text: stickyText.default(''), color: stickyColor.default('yellow') });
export const stickyMoveInput = stickyId.extend({ position: z.number().int().positive() });
