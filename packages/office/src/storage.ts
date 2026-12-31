declare const officeRef: unique symbol;

/** Bound at the host boundary. The underlying string has no Office-defined syntax. */
export type OfficeRef<Kind extends string> = string & { readonly [officeRef]: Kind };

export type RevisionMatch<Ref> = {
  readonly ref: Ref;
  readonly expectedRevision: number;
};

export type Versioned<Row, Ref = OfficeRef<'row'>> = {
  readonly ref: Ref;
  readonly row: Row;
  readonly revision: number;
  readonly trashed: boolean;
};

export interface PageQuery<Ref> {
  readonly after?: Ref;
  readonly limit?: number;
}

export interface RowQuery<Ref = OfficeRef<'row'>> extends PageQuery<Ref> {
  readonly includeTrashed?: boolean;
}

export interface Page<Item, Ref = OfficeRef<'row'>> {
  readonly items: readonly Item[];
  readonly next?: Ref;
}

export interface HistoryEntry<Snapshot = unknown> {
  readonly revision: number;
  readonly snapshot: Snapshot;
  /** Older entries may have no reliable save time. */
  readonly savedAt?: number;
  readonly name?: string;
}

export interface RevisionedStore<Row, Ref = OfficeRef<'row'>> {
  list(query: RowQuery<Ref>): Promise<Page<Versioned<Row, Ref>, Ref>>;
  read(ref: Ref): Promise<Versioned<Row, Ref> | undefined>;
  transact<T>(work: (tx: RevisionedTransaction<Row, Ref>) => Promise<T>): Promise<T>;
}

export interface RevisionedTransaction<Row, Ref = OfficeRef<'row'>> {
  read(ref: Ref): Promise<Versioned<Row, Ref> | undefined>;
  create(ref: Ref, row: Row): Promise<Versioned<Row, Ref>>;
  compareAndSwap(ref: Ref, expectedRevision: number, row: Row): Promise<Versioned<Row, Ref>>;
  appendHistory(ref: Ref, entry: HistoryEntry): Promise<void>;
  readHistory(ref: Ref): Promise<HistoryEntry[]>;
  setTrash(ref: Ref, expectedRevision: number, trashed: boolean): Promise<Versioned<Row, Ref>>;
  /** Permanently remove a row and its history. It can't be undone, so ask for the person's approval first.
   * Optional so that existing host stores still type-check; the bundled memory and SQLite stores have it.
   */
  delete?(ref: Ref, expectedRevision: number): Promise<void>;
}

export interface OfficeTransaction<Rows> {
  store<Entity extends keyof Rows & string>(
    entity: Entity,
  ): RevisionedTransaction<Rows[Entity], OfficeRef<Entity>>;
}

export interface OfficeUnitOfWork<Rows> {
  /** Commit all enlisted writes and history together when work resolves. */
  transact<T>(work: (tx: OfficeTransaction<Rows>) => Promise<T>): Promise<T>;
}

export type SourceRef = OfficeRef<'source'>;

export interface SourceWriteback<Content> extends RevisionMatch<SourceRef> {
  readonly content: Content;
}

/** Bind this port to the active unit of work for atomic document and source edits. */
export interface SourceWritebackPort<Content = string> {
  writeback(input: SourceWriteback<Content>): Promise<Versioned<Content, SourceRef>>;
}

export type BlobRef = OfficeRef<'blob'>;
export type StagedBlob = OfficeRef<'staged-blob'>;

/** Structural abort signal shared by browser and Node hosts. */
export interface OfficeAbortSignal {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface OfficeBlobStore {
  read(ref: BlobRef, signal?: OfficeAbortSignal): Promise<Uint8Array>;
  stage(bytes: Uint8Array, signal?: OfficeAbortSignal): Promise<StagedBlob>;
  publish(staged: StagedBlob): Promise<BlobRef>;
  discard(staged: StagedBlob): Promise<void>;
}

export { OfficeError } from './core/errors.js';
export type { OfficeErrorCode } from './core/errors.js';

export {
  defaultHistoryRetention, previewHistoryRetention,
  historyRetentionNamespace, historyRetentionDefinitions, historyRetentionConfirmation,
  type HistoryRetentionPolicy,
} from './core/history-retention.js';

export { withOfficeUndo, type OfficeUndoPort } from './core/undo.js';
