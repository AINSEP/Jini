import type { PdfSignInput, PdfSigningSuggestion } from './signing.js';
import { avoidPrintedText } from './signing-placement.js';
import { labelFormFields } from './form-labels.js';
import type { PdfField, PdfPageLayout, PdfValue } from './form-types.js';
export * from './signing.js';
export { avoidPrintedText } from './signing-placement.js';
export type { PdfField, PdfFormWidget, PdfLayoutLine, PdfLayoutText, PdfPageLayout, PdfValue } from './form-types.js';

export type PdfUnsupportedReason =
  | 'encrypted' | 'signed' | 'xfa' | 'no-text-layer' | 'malformed' | 'unsupported-field' | 'unsupported-glyph';

export type PdfFailure =
  | { readonly kind: 'unsupported'; readonly reason: PdfUnsupportedReason; readonly message: string }
  | { readonly kind: 'invalid-input' | 'error'; readonly message: string };

export type PdfResult<T> = { readonly kind: 'ok'; readonly value: T } | PdfFailure;
export type PdfBytes = { readonly bytes: Uint8Array };
export interface PdfStructure {
  readonly pageCount: number | null;
  readonly pageSizes?: readonly { width: number; height: number }[];
  readonly metadata: {
    readonly title?: string | undefined;
    readonly author?: string | undefined;
    readonly subject?: string | undefined;
    readonly keywords?: string | undefined;
    readonly creator?: string | undefined;
    readonly producer?: string | undefined;
    readonly createdAt?: string | undefined;
    readonly modifiedAt?: string | undefined;
  };
  readonly fields: readonly PdfField[];
  readonly encrypted: boolean;
  /** Presence of an applied signature, without validation of its trust or integrity. */
  readonly signed: boolean | null;
  readonly xfa: boolean | null;
  readonly acroFormFallback?: boolean;
}

export interface PdfInspection extends PdfStructure {
  /** An image was found and the document had no extractable text. Null when unreadable. */
  readonly scanned: boolean | null;
  readonly hasTextLayer: boolean | null;
}

/** Page numbers and inclusive range bounds are one-based. */
export interface PdfRange { readonly start: number; readonly end: number }
export interface PdfPageText { readonly page: number; readonly text: string }
export interface PdfTextInput extends PdfBytes { readonly pages?: readonly number[] | undefined }
export interface PdfLayoutInput extends PdfTextInput { readonly includeRules?: boolean | undefined; readonly forSigning?: boolean;
  /** Skip this many blank lines on each selected page. */
  readonly lineOffset?: number | undefined }
export interface PdfFillInput extends PdfBytes {
  readonly values: Readonly<Record<string, PdfValue>>;
  readonly flatten?: boolean | undefined;
}
export interface PdfMergeInput { readonly files: readonly PdfBytes[] }
export interface PdfSplitInput extends PdfBytes { readonly ranges: readonly PdfRange[] }
export interface PdfPageInput extends PdfBytes { readonly pages: readonly number[] }
export interface PdfRotateInput extends PdfPageInput { readonly degrees: 90 | 180 | 270 | -90 | -180 | -270 }
export interface PdfImageInput extends PdfBytes {
  readonly image: Uint8Array;
  readonly format: 'png' | 'jpeg';
  readonly page: number;
  /** Coordinates in PDF points from the unrotated page's lower-left origin. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfEditPort {
  inspectStructure(input: PdfBytes): Promise<PdfResult<PdfStructure>>;
  fillForm(input: PdfFillInput): Promise<PdfResult<Uint8Array>>;
  merge(input: PdfMergeInput): Promise<PdfResult<Uint8Array>>;
  split(input: PdfSplitInput): Promise<PdfResult<Uint8Array[]>>;
  signatureWidgets?(input: PdfBytes): Promise<PdfResult<PdfSigningSuggestion[]>>;
  signCopy?(input: PdfSignInput): Promise<PdfResult<Uint8Array>>;
  addImage(input: PdfImageInput): Promise<PdfResult<Uint8Array>>;
  rotate(input: PdfRotateInput): Promise<PdfResult<Uint8Array>>;
  reorder(input: PdfPageInput): Promise<PdfResult<Uint8Array>>;
  deletePages(input: PdfPageInput): Promise<PdfResult<Uint8Array>>;
}

export interface PdfTextPort {
  layout?(input: PdfLayoutInput): Promise<PdfResult<PdfPageLayout[]>>;
  signatureLines?(input: PdfBytes): Promise<PdfResult<PdfSigningSuggestion[]>>;
  profile(input: PdfBytes): Promise<PdfResult<{ hasTextLayer: boolean; scanned: boolean }>>;
  extractText(input: PdfTextInput): Promise<PdfResult<PdfPageText[]>>;
}

export interface PdfApi extends Omit<PdfEditPort, 'inspectStructure' | 'signCopy' | 'signatureWidgets'> {
  detectSignFields(input: PdfBytes): Promise<PdfResult<PdfSigningSuggestion[]>>;
  signCopy(input: PdfSignInput): Promise<PdfResult<Uint8Array>>;
  inspect(input: PdfBytes): Promise<PdfResult<PdfInspection>>;
  extractText(input: PdfTextInput): Promise<PdfResult<PdfPageText[]>>;
  layout(input: PdfLayoutInput): Promise<PdfResult<PdfPageLayout[]>>;
}

export interface PdfViewDocument<Surface> {
  readonly pageCount: number;
  text(input: { page: number }): Promise<PdfResult<PdfPageText>>;
  render(input: { page: number; surface: Surface; maxWidth: number; signal?: AbortSignal; interactiveForms?: boolean }): Promise<PdfResult<void>>;
  close(): Promise<void>;
}

export interface PdfViewerPort<Surface> {
  open(input: PdfBytes): Promise<PdfResult<PdfViewDocument<Surface>>>;
}

export function createPdf({ edits, text }: { edits: PdfEditPort; text: PdfTextPort }): PdfApi {
  return {
    detectSignFields: (input) => detectSignFields({ input, edits, text }),
    signCopy: (input) => edits.signCopy?.(input) ?? Promise.resolve(unsupported({ reason: 'unsupported-field' })),
    inspect: async (input) => {
      const structure = await edits.inspectStructure(input);
      if (structure.kind !== 'ok') return structure;
      const raw = structure.value;
      if (raw.encrypted || (raw.xfa && !raw.acroFormFallback)) {
        return { kind: 'ok', value: { ...raw, fields: labelFormFields(raw.fields), scanned: null, hasTextLayer: null } };
      }
      const pages = [...new Set(raw.fields.flatMap((field) =>
        field.widgets?.filter((widget) => !widget.label && !field.label || field.type === 'checkbox' || field.type === 'radio')
          .map(({ page }) => page) ?? []))];
      const [profile, layout] = await Promise.all([text.profile(input),
        pages.length && text.layout ? text.layout({ ...input, pages, includeRules: false }) : undefined]);
      if (profile.kind !== 'ok') return profile;
      return { kind: 'ok', value: { ...raw, ...profile.value, fields: labelFormFields(raw.fields, layout?.kind === 'ok' ? layout.value : []) } };
    },
    extractText: async (input) => {
      const structure = await edits.inspectStructure(input);
      if (structure.kind !== 'ok') return structure;
      if (structure.value.encrypted) return unsupported({ reason: 'encrypted' });
      if (structure.value.xfa && !structure.value.acroFormFallback) return unsupported({ reason: 'xfa' });
      return text.extractText(input);
    },
    layout: async (input) => {
      const structure = await edits.inspectStructure(input);
      if (structure.kind !== 'ok') return structure;
      if (structure.value.encrypted) return unsupported({ reason: 'encrypted' });
      return text.layout?.(input) ?? unsupported({ reason: 'no-text-layer' });
    },
    fillForm: (input) => edits.fillForm(input),
    merge: (input) => edits.merge(input),
    split: (input) => edits.split(input),
    addImage: (input) => edits.addImage(input),
    rotate: (input) => edits.rotate(input),
    reorder: (input) => edits.reorder(input),
    deletePages: (input) => edits.deletePages(input),
  };
}

async function detectSignFields({ input, edits, text }: { input: PdfBytes; edits: PdfEditPort; text: PdfTextPort }) {
  const widgets = edits.signatureWidgets ? await edits.signatureWidgets(input) : { kind: 'ok' as const, value: [] };
  if (widgets.kind !== 'ok') return widgets;
  const lines = text.signatureLines ? await text.signatureLines(input) : { kind: 'ok' as const, value: [] };
  if (lines.kind !== 'ok') return lines;
  const found = await positionSignatureWidgets({ input, text, widgets: widgets.value });
  addSignatureLines(found, lines.value);
  return { kind: 'ok' as const, value: found.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x) };
}

function addSignatureLines(found: PdfSigningSuggestion[], lines: readonly PdfSigningSuggestion[]) {
  for (const line of lines) {
    if (!found.some((field) => overlaps({ field, line }))) found.push(line);
  }
}

async function positionSignatureWidgets({ input, text, widgets }: { input: PdfBytes; text: PdfTextPort; widgets: PdfSigningSuggestion[] }) {
  if (!widgets.length || !text.layout) return [];
  const pages = [...new Set(widgets.map(({ page }) => page))];
  const layout = await text.layout({ ...input, pages, forSigning: true });
  if (layout.kind !== 'ok') return [];
  const byPage = new Map(layout.value.map((page) => [page.page, page]));
  return widgets.flatMap((widget) => {
    const page = byPage.get(widget.page);
    const rect = page && avoidPrintedText({ rect: widget, kind: 'signature', page });
    return rect && rect.width >= 0.01 && rect.height >= 0.01 ? [{ ...widget, ...rect }] : [];
  });
}

function overlaps({ field, line }: { field: PdfSigningSuggestion; line: PdfSigningSuggestion }) {
  return field.page === line.page && field.x < line.x + line.width && line.x < field.x + field.width
    && field.y < line.y + line.height && line.y < field.y + field.height;
}

const messages: Record<PdfUnsupportedReason, string> = {
  encrypted: 'This PDF is encrypted.',
  signed: 'Editing would invalidate the PDF’s digital signature.',
  xfa: 'This PDF contains an XFA form.',
  'no-text-layer': 'The selected pages have no extractable text layer. Image-only pages need OCR.',
  malformed: 'The PDF is malformed or truncated.',
  'unsupported-field': 'This PDF field cannot be edited.',
  'unsupported-glyph': 'The form appearance font does not cover all the supplied characters.',
};

export function unsupported({ reason }: { reason: PdfUnsupportedReason }): PdfFailure {
  return { kind: 'unsupported', reason, message: messages[reason] };
}

export interface PdfAssetRequest {
  readonly kind: 'cMapUrl' | 'standardFontDataUrl' | 'wasmUrl';
  readonly filename: string;
}
