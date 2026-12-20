export type {
  Doc, DocCreate, DocEdit, DocExport, DocPort, DocRead, DocSave, DocSelection, DocSnapshot,
  DocumentContent, DocumentPatch, EditorTarget, RevisionTarget,
} from './docs/types.js';
export { cleanDocument, fromMarkdown, toMarkdown } from './docs/transforms.js';
export { patchDocument, readDocument } from './docs/patches.js';
export { OfficeError } from './core/errors.js';
