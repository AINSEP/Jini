declare const model: unique symbol;

/** Reserved for the Doc model. */
export type Doc = { readonly [model]: never };

export type {
  DocCreate, DocEdit, DocExport, DocPort, DocRead, DocRef, DocSave, DocSelection, DocSnapshot,
  DocumentContent, DocumentPatch, DocumentRead, EditorTarget, RevisionTarget,
} from './docs/types.js';
export { cleanDocument, fromMarkdown, toMarkdown } from './docs/transforms.js';
export { patchDocument, readDocument, readFormatting } from './docs/patches.js';
export { OfficeError } from './core/errors.js';
export { updateLiveDocument } from './docs/live.js';
export type { LiveDocOperation, LiveDocRequest, LiveDocSnapshot } from './docs/live.js';
export { createDocCommands, registerDocImageCommand } from './docs/commands.js';
export type { DocCommandHost } from './docs/commands.js';
export { registerDocDeleteCommand } from './docs/delete-command.js';
