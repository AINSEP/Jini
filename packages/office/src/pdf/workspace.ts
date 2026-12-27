import type { OfficeFile } from '../export.js';
import type { OfficeRef } from '../storage.js';
import type { PdfApi, PdfAssetRequest, PdfInspection, PdfLayoutInput, PdfPageLayout, PdfResult, PdfSigningRect } from './index.js';

export interface PdfLibraryEntry {
  readonly id: string;
  readonly name: string;
  readonly signed?: boolean;
  readonly status: 'local' | 'shared' | 'draft';
  readonly created?: string;
  readonly size?: number;
}

/** A PDF as the PDFs page and `pdf.list` show it: page count and signing progress included. */
export interface PdfListEntry extends PdfLibraryEntry {
  /** Null when the PDF is too large to count quickly, encrypted or unreadable. */
  readonly pages: number | null;
  /** Signing fields placed on this PDF and how many still wait for a value. */
  readonly signing: { readonly fields: number; readonly pending: number; readonly signedCopyId?: string };
}

export type PdfEdits = { readonly id: string; readonly values?: Readonly<Record<string, PdfValue>> | undefined };
export type PdfFillDraftInput = { fileId: string; values: Readonly<Record<string, PdfValue>> };
export type PdfFillDraftResult = PdfResult<{ drafts: PdfLibraryEntry[] }>;

export const pdfSigningPanels = ['fields', 'signers', 'sign'] as const;
export type PdfSigningPanel = typeof pdfSigningPanels[number];
export const fileDetailsTabs = ['details', 'tags', 'actions'] as const;
export type FileDetailsTab = typeof fileDetailsTabs[number];
export type ViewerFileSheet<Content> = {
  tabs: Readonly<Record<FileDetailsTab, Content>>;
  summary: Content;
};
export const pdfViewerTabs = [...pdfSigningPanels, ...fileDetailsTabs] as const;
export type PdfViewerTab = typeof pdfViewerTabs[number];
export const viewerSheetSizing = { initial: 40, min: 20, max: 75 } as const;
export type PdfFormTarget = { name: string; widget: number };
export type PdfPageObservation = { id: string; page: number; pageNavigation: number };
export type PdfSignatureRequest = { requestId: string; signers: string[] };
export type PdfSignatureResponse = { id: string; requestId: string; appearance: PdfSignatureAppearance | null };
export type PdfViewState = { page: number; zoom: number; panel: PdfViewerTab; panelOpen: boolean; sheetHeight: number; pageNavigation: number; guided: boolean; findOpen: boolean; includeCertificate?: boolean | undefined;
  focusedFieldId: string | null; focusedFormField: PdfFormTarget | null; signatureRequest?: PdfSignatureRequest | undefined };
export type PdfViewChanges = Partial<Omit<PdfViewState, 'signatureRequest' | 'pageNavigation'>>;
export const initialPdfView: PdfViewState = { page: 1, zoom: 100, panel: 'fields', panelOpen: false, sheetHeight: viewerSheetSizing.initial, pageNavigation: 0, guided: false, findOpen: false, focusedFieldId: null, focusedFormField: null };
export type PdfFindInput = { id: string; query?: string; pages?: number[]; includeLines?: boolean; includeOcr?: boolean; limit?: number; includeSummary?: boolean; lineOffset?: number };
/** `ocr` matches come from reading an image-only page and can carry a 0 to 1 `confidence`. `ocr-skipped` marks a page OCR did not read, with the `reason` (`limit`, `timeout`, `failed` or `unavailable`). `lines-skipped` says more blank lines exist than are listed, and its `reason` is a sentence saying how many. */
export type PdfFindMatch = { page: number; text: string; bounds: PdfSigningRect; source: 'text' | 'underscore' | 'rule' | 'checkbox' | 'ocr' | 'ocr-skipped' | 'lines-skipped' | 'text-truncated'; near?: string | undefined; blankId?: string;
  confidence?: number; reason?: string };

export type PdfFindResult = {
  matches: PdfFindMatch[];
  /** Findings before the requested limit, including any capped form lines. */
  matchCount: number;
  /** One-based pages with findings, including pages beyond the requested limit. */
  pages: number[];
  /** Continue a single-page blank-line search at this offset when more lines remain. */
  nextLineOffset?: number;
  /** True when the searched pages have no non-whitespace selectable text. */
  noSelectableText: boolean;
};

export interface PdfBridge {
  open(input: { id: string }): Promise<unknown>;
  find(input: PdfFindInput): Promise<PdfFindMatch[]>;
  view(input: { id: string } & PdfViewChanges): Promise<PdfViewState>;
  viewState(input: { id: string }): Promise<PdfViewState>;
  onViewChanged(input: { listener: () => void }): () => void;
  startSigning(input: { id: string }): Promise<PdfViewState>;
  signing: PdfSigningBridge;
  onChanged: (input: { listener: () => void }) => () => void;
  list: (input: Record<string, never>) => Promise<PdfListEntry[]>;
  import: (input: Record<string, never>) => Promise<PdfLibraryEntry[]>;
  read: (input: { id: string }) => Promise<{ bytes: Uint8Array; inspection: PdfResult<PdfInspection>; electronicSigned?: boolean | undefined }>;
  share: (input: { id: string; shared: boolean }) => Promise<void>;
  rename: (input: { id: string; name: string }) => Promise<PdfLibraryEntry>;
  preview: (input: PdfEdits) => Promise<PdfResult<Uint8Array>>;
  save: (input: PdfEdits) => Promise<PdfResult<{ saved: boolean }>>;
  loadAsset: (input: PdfAssetRequest) => Promise<Uint8Array>;
}

export const pdfFileIdPattern = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';

export function pdfIdsInMessage({ prompt }: { prompt: string }): string[] {
  const references = prompt.matchAll(new RegExp(`\\b(?:PDF|LIB):(${pdfFileIdPattern})\\b`, 'gu'));
  return [...new Set(Array.from(references, (match) => match[1]!))];
}

import type {
  PdfSignatureAppearance, PdfSigningField, PdfSigningFieldInput, PdfSigningSuggestion, PdfValue,
} from './index.js';

export const maxSigningFields = 200;

/**
 * Width and height limits (1 to 4096 pixels) for drawn and uploaded signing images.
 * Each defaults to 4096.
 * `bytes` caps each decoded PNG and is off unless the host sets it.
 */
export type PdfSigningImageLimits = Readonly<{ width?: number; height?: number; bytes?: number }>;
export const maxSignatureImageLength = 360_000;

export interface PdfSigningDraft {
  revision: number;
  signer?: string | null;
  fields: PdfSigningField[];
  appearances: Record<string, PdfSignatureAppearance>;
  signedCopy?: PdfLibraryEntry;
}

export function selectedPdfSigner(draft?: PdfSigningDraft) {
  if (!draft) return '';
  if (draft.signer !== undefined) return draft.signer ?? '';
  const pending = new Set(draft.fields.filter(({ value }) => !value).map(({ signer }) => signer));
  if (pending.size === 1) return [...pending][0]!;
  const assigned = new Set(draft.fields.map(({ signer }) => signer));
  return assigned.size === 1 ? [...assigned][0]! : '';
}

export type PdfSigningChange =
  | { action: 'add'; fields: PdfSigningFieldInput[] }
  | { action: 'signer'; signer: string | null }
  | { action: 'edit'; fieldId: string; field: PdfSigningFieldInput }
  | { action: 'remove' | 'clear'; fieldId: string }
  | { action: 'apply'; fieldId: string; appearance?: PdfSignatureAppearance | undefined; text?: string | undefined; checked?: boolean | undefined };

export type PdfSigningTarget = { id: string; revision: number };
export type PdfSigningFillValue = { fieldId: string; value: string | boolean };

export interface PdfSigningBridge {
  state(input: { id: string }): Promise<{ draft: PdfSigningDraft; saved: PdfSignatureAppearance | null }>;
  detect(input: { id: string }): Promise<PdfSigningSuggestion[]>;
  update(input: PdfSigningTarget & { change: PdfSigningChange }): Promise<PdfSigningDraft>;
  adopt(input: { appearance: PdfSignatureAppearance | null }): Promise<void>;
  finish(input: PdfSigningTarget & { values?: Readonly<Record<string, PdfValue>> | undefined; includeCertificate?: boolean | undefined }): Promise<PdfSigningDraft>;
}

const PDFS_PANEL_ID = 'pdfs';

export const pdfsHash = (id?: string) => id ? `#/${PDFS_PANEL_ID}/${id}` : `#/${PDFS_PANEL_ID}`;

export function pdfIdFromHash(hash: string) {
  const [route, record] = hash.replace(/^#\/?/u, '').split('?')[0]!.split('/');
  return route === PDFS_PANEL_ID ? record && new RegExp(`^${pdfFileIdPattern}$`, 'iu').test(record) ? record : undefined : undefined;
}


/** The host maps opaque document references to its legacy wire identifiers. */
export type PdfRef = OfficeRef<'pdf'>;
export interface PdfTarget { readonly ref: PdfRef }
export type PdfPageEdit =
  | { readonly action: 'rotate'; readonly pages: readonly number[]; readonly degrees: 90 | 180 | 270 | -90 | -180 | -270 }
  | { readonly action: 'reorder' | 'delete'; readonly pages: readonly number[] };

export interface PdfDocumentPort {
  list(query?: { query?: string }): Promise<PdfListEntry[]>;
  inspect(target: PdfTarget): ReturnType<PdfApi['inspect']>;
  find(input: PdfTarget & Omit<PdfFindInput, 'id'>): Promise<PdfFindMatch[]>;
  layout(input: PdfTarget & Omit<PdfLayoutInput, 'bytes'>): Promise<PdfResult<PdfPageLayout[]>>;
  pageImage(input: PdfTarget & { page: number }): Promise<OfficeFile>;
  editPages(input: PdfTarget & PdfPageEdit): Promise<OfficeFile>;
  export(input: PdfTarget & Omit<PdfEdits, 'id'>): Promise<OfficeFile>;
}

export type PdfRevisionTarget = PdfTarget & { revision: number };
export interface PdfSigningPort {
  signingState(target: PdfTarget): ReturnType<PdfSigningBridge['state']>;
  detectFields(target: PdfTarget): ReturnType<PdfSigningBridge['detect']>;
  editDraft(input: PdfRevisionTarget & { change: PdfSigningChange }): Promise<PdfSigningDraft>;
  applyBatch(input: PdfRevisionTarget & {
    values?: PdfSigningFillValue[];
    placements?: (PdfSigningFieldInput & { initialValue?: string | boolean })[];
    marks?: { fieldId?: string };
  }): Promise<PdfSigningDraft>;
  adoptAppearance(input: { appearance: PdfSignatureAppearance | null }): Promise<void>;
  finishSigning(input: PdfRevisionTarget & Omit<Parameters<PdfSigningBridge['finish']>[0], 'id' | 'revision'>): Promise<PdfSigningDraft>;
}

export interface PdfViewerState {
  open(target: PdfTarget): Promise<PdfViewState>;
  setView(input: PdfTarget & PdfViewChanges): Promise<PdfViewState>;
}

/** Default whole-file limit for PDF imports and reads. */
export const defaultPdfBytes = 64 * 1024 * 1024;
