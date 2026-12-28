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
  | { op: 'doc.replace_section'; section: number; markdown: string; keepFormatting?: boolean;
      /** Delete the section's tables that the Markdown does not rewrite. Omitted tables are kept by default. */
      removeTables?: boolean }
  | { op: 'doc.rewrite_selection'; expected: string; markdown: string; keepFormatting?: boolean }
  | { op: 'doc.replace_text'; find: string; replace: string; occurrence?: 'all' | number }
  | { op: 'doc.format'; section?: number; bold?: boolean; italic?: boolean; underline?: boolean;
      font?: string; size?: string; color?: string; highlight?: string; spacing?: '1' | '1.15' | '1.5' | '2';
      align?: 'left' | 'center' | 'right' | 'justify';
      /** Style only this phrase. `occurrence` picks one match; all matches by default. */
      find?: string; occurrence?: 'all' | number;
      strikethrough?: boolean; superscript?: boolean; subscript?: boolean; code?: boolean;
      /** Removes character formatting first, and paragraph formatting when no phrase is given. */
      clear?: boolean;
      /** A web or mail address, or `none` to remove links. */
      link?: string;
      heading?: 0 | 1 | 2 | 3 | 4 | 5 | 6; paragraphStyle?: 'normal' | 'title' | 'subtitle'; indent?: number; columns?: 1 | 2 | 3 }
  | { op: 'doc.page'; size?: 'letter' | 'a4' | 'legal'; margin?: 'normal' | 'narrow' | 'wide'; orientation?: 'portrait' | 'landscape';
      /** An empty string removes it. */
      header?: string; footer?: string }
  | { op: 'doc.insert_element'; element: 'page_break' | 'horizontal_rule' | 'table_of_contents' | 'comment' | 'footnote';
      afterSection?: number; find?: string; occurrence?: number; text?: string }
  | { op: 'doc.remove_element';
      element: 'comment' | 'footnote' | 'page_break' | 'horizontal_rule' | 'table_of_contents' | 'table' | 'table_rows' | 'table_columns';
      index?: number; table?: number; count?: number }
  | { op: 'doc.edit_table'; table: number; action: 'insert_row' | 'insert_column' | 'merge_cells' | 'split_cell' | 'toggle_header_row' | 'toggle_header_column'
        | 'toggle_header_cell';
      row?: number; column?: number; toRow?: number; toColumn?: number }
  | { op: 'doc.move_section'; section: number; before?: number };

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
