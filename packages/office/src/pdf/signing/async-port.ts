import type { PdfSignatureAppearance } from '../index.js';
import type { PdfLibraryEntry, PdfSigningDraft } from '../workspace.js';
import type { PdfLibraryFile } from '../core/pdf-library.js';

/**
 * Who a signing service works for. Both ids are opaque host strings; Jini only passes them back.
 * Build one service per workspace and person: its caches and undo receipts are not shared.
 */
export type PdfSigningScope = { workspaceId: string; personId: string };

type Target = { workspaceId: string; id: string };

/** The source PDFs of one host. `createPdfLibrary` satisfies it for a synchronous Library. */
export type PdfSigningSource = {
  entry(input: Target): PdfLibraryEntry | undefined | Promise<PdfLibraryEntry | undefined>;
  read(input: Target): Promise<PdfLibraryFile | undefined>;
};

export type PdfSigningAudit = {
  certificateId: string;
  actor: 'user' | 'agent';
  finalizedAt: string;
  fields: { id: string; page: number; kind: string; signer: string; required: boolean; at?: string | undefined }[];
};

export type PdfSigningPublication = PdfSigningScope & {
  /** Stable across retries of one signing by one person; different for any other signing. */
  operationId: string;
  sourceId: string;
  sourceSha256: string;
  expectedRevision: number;
  name: string;
  bytes: Uint8Array;
  sha256: string;
  /** The draft to store, given the new Library id. */
  signedDraft: (signedId: string) => PdfSigningDraft;
  audit: PdfSigningAudit;
  chatId?: string | undefined;
  signal?: AbortSignal | undefined;
};

/**
 * The signing state of a host whose database is asynchronous. A draft is shared by its workspace,
 * so an applied mark is visible to everyone who can read the draft, and a caller could pass it back
 * as an explicit appearance. The saved, reusable signature is private to one person.
 *
 * Removed-field receipts and batch undo functions live in the service's memory, not in this store:
 * they do not survive a restart or move between servers.
 */
export type AsyncPdfSigningStore = {
  readDraft(input: Target): Promise<PdfSigningDraft | undefined>;
  /**
   * Compare-and-set. Store `draft` only if the stored revision equals `expectedRevision`, and
   * return false otherwise. A PDF with no stored draft has revision 0, so `expectedRevision: 0`
   * then means create-if-absent, which must be atomic: of two concurrent creates, one returns false.
   */
  writeDraft(input: Target & { expectedRevision: number; draft: PdfSigningDraft }): Promise<boolean>;
  /** Must never return another person's signature. */
  readSignature(input: PdfSigningScope): Promise<PdfSignatureAppearance | null>;
  saveSignature(input: PdfSigningScope & { appearance: PdfSignatureAppearance | null }): Promise<void>;
  /** The signed copy that an earlier `publish` with this operation id created, if any. */
  findPublished(input: { workspaceId: string; operationId: string }): Promise<{ id: string } | undefined>;
  /**
   * Store the signed PDF, its draft and its audit record, and return the new Library id.
   * Put the bytes in blob storage first, then write the file record, draft and audit in one
   * transaction. Jini holds no transaction open while calling this, so inside yours you must:
   * - return the earlier id, writing nothing, if `operationId` was already published. Two
   *   concurrent retries can both miss `findPublished`.
   * - otherwise refuse if the draft revision is no longer `expectedRevision`, with
   *   `CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.')`.
   * - refuse if the source PDF no longer has `sourceSha256`, with
   *   `CommandRefusal('CHANGED', 'The source PDF changed while signing. Open it and review the draft again.')`.
   * - write nothing if `signal` has aborted.
   * Access and saved-signature checks run just before this call, not inside your transaction.
   * The returned id must be a UUID v4 (`pdfFileIdPattern`).
   */
  publish(input: PdfSigningPublication): Promise<{ id: string }>;
};

