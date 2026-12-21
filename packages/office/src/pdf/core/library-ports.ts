export interface LibraryItem {
  id: string;
  name: string;
  mime: string;
  source: string;
  size: number;
  sha256: string;
  created: string;
  shared: boolean;
}
export type LibraryLink = { kind: 'chat'; targetId: string };

export type DocumentFailure = (failure: { operation: string; error: unknown }) => unknown;
export type DocumentFile = { name: string; bytes: Uint8Array };
export type DocumentSave = DocumentFile & {
  source: string; id?: string; tags?: readonly string[]; link?: LibraryLink | undefined; limit?: number;
  validate?: (input: { item: LibraryItem }) => void;
};
export type DocumentLibrary = {
  get(input: { id: string }): LibraryItem | undefined;
  list(input: { mime: string; offset: number; limit: number }): { items: LibraryItem[]; more: boolean };
  read(input: { sha256: string; limit: number }): Promise<Uint8Array>;
  /** Run onInsert in the same transaction as metadata and link publication. */
  save(input: DocumentSave, onInsert?: (item: LibraryItem) => void): Promise<LibraryItem>;
  saveBatch(inputs: readonly DocumentSave[]): Promise<LibraryItem[]>;
  rename(input: { id: string; name: string; authorize?: (item: LibraryItem) => void }): Promise<LibraryItem>;
  share(input: { id: string; shared: boolean }): Promise<void>;
};
export type VisibleDocument = (input: { reference: string; chatId: string; approved?: readonly string[] }) => LibraryItem;
