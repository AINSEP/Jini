import type { OfficeFile } from '../export.js';
import type { OfficeRef, RevisionMatch } from '../storage.js';

export type DocRef = OfficeRef<'doc'>;
export type EditorTarget = { readonly ref: DocRef; readonly node?: OfficeRef<'editor-node'> };
export type RevisionTarget = EditorTarget & RevisionMatch<DocRef>;

/** Editor positions are opaque to the headless implementation. */
export type DocSelection = { from: number; to: number; text: string };
export type DocumentContent = { kind: 'Document'; html: string };
export type DocumentRead = {
  text: string;
  sections: { section: number; heading: string; level: number }[];
  selection: string | undefined;
  truncated: boolean;
};

export type DocSnapshot = DocumentContent & {
  target: EditorTarget;
  title: string;
  revision: number;
  acceptedRevision: number;
  pending: number;
  canUndo: boolean;
  latestEdit?: string;
};

export type DocRead = DocumentRead & Pick<DocSnapshot,
  'target' | 'title' | 'revision' | 'acceptedRevision' | 'pending' | 'canUndo'>;

export type DocumentPatch =
  | { op: 'doc.edit'; html: string; review?: boolean }
  | { op: 'doc.insert_image'; bytes: Uint8Array; alt?: string; afterSection?: string | number }
  | { op: 'doc.insert'; markdown: string; afterSection?: number }
  | { op: 'doc.replace_section'; section: number; markdown: string; keepFormatting?: boolean }
  | { op: 'doc.rewrite_selection'; expected: string; markdown: string; keepFormatting?: boolean }
  | { op: 'doc.replace_text'; find: string; replace: string; occurrence?: 'all' | number }
  | { op: 'doc.format'; section?: number; bold?: boolean; italic?: boolean; underline?: boolean;
      font?: string; size?: string; color?: string; highlight?: string; spacing?: '1' | '1.15' | '1.5' | '2';
      align?: 'left' | 'center' | 'right' | 'justify' };

export type DocCreate = { title: string } & ({ html: string } | { markdown: string });
export type DocEdit = RevisionTarget & { patch: DocumentPatch; suggestion?: boolean; selection?: DocSelection };
export type DocSave = RevisionTarget;
export type DocExport = RevisionTarget & { format: 'docx' | 'pdf' | 'md' | 'html' };

/** Host-facing document operations. Codecs and live editors bind this port separately. */
export interface DocPort {
  create(input: DocCreate): Promise<DocSnapshot>;
  open(target: EditorTarget): Promise<DocSnapshot>;
  read(target: EditorTarget, selection?: DocSelection): Promise<DocRead>;
  edit(input: DocEdit): Promise<DocSnapshot>;
  accept(target: RevisionTarget): Promise<DocSnapshot>;
  undo(target: RevisionTarget): Promise<DocSnapshot>;
  save(input: DocSave): Promise<DocSnapshot>;
  importFile(file: OfficeFile): Promise<DocSnapshot>;
  export(input: DocExport): Promise<OfficeFile>;
}
