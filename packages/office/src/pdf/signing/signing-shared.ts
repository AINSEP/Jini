import { pdfLinePageSize } from '../layout-limits.js';
/** Steps that the synchronous and asynchronous signing services do the same way. */
import { CommandRefusal } from '../command-errors.js';
import { avoidPrintedText, type PdfApi, type PdfInspection, type PdfPageLayout, type PdfResult, type PdfSignatureAppearance, type PdfSigningCertificate } from '../index.js';
import type { PdfSigningBridge, PdfSigningDraft } from '../workspace.js';
import type { PdfLibraryFile } from '../core/pdf-library.js';
import type { PdfSigningService } from '../core/pdf-signing-service.js';
import { appearanceKey } from './signing-fields.js';
import type { createBlankCache } from './signing-blanks.js';

export type ReadPdf = (id: string) => Promise<PdfLibraryFile | undefined>;

export function value<T>(result: PdfResult<T>) {
  if (result.kind !== 'ok') throw new CommandRefusal('INPUT', result.message);
  return result.value;
}

async function requireFile(read: ReadPdf, id: string) {
  const file = await read(id);
  if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
  return file;
}

export function createInspectionLookup(api: PdfApi, read: ReadPdf) {
  const inspections = new Map<string, Promise<PdfInspection>>();
  const inspect = async (id: string) => value(await api.inspect(await requireFile(read, id)));
  return (id: string) => {
    const known = inspections.get(id);
    if (known) return known;
    if (inspections.size >= 32) inspections.delete(inspections.keys().next().value!);
    const result = inspect(id).catch((error: unknown) => {
      if (inspections.get(id) === result) inspections.delete(id);
      throw error;
    });
    inspections.set(id, result);
    return result;
  };
}

export function editablePageCount({ encrypted, signed, xfa, acroFormFallback, pageCount }: PdfInspection) {
  if (encrypted || signed || (xfa && !acroFormFallback) || !pageCount) {
    throw new CommandRefusal('INPUT', 'This PDF is protected or does not support editing.');
  }
  return pageCount;
}

export function fieldPlacer(api: PdfApi, read: ReadPdf): PdfSigningService['placeFields'] {
  return async (id, fields) => {
    const file = await requireFile(read, id);
    const pages = [...new Set(fields.map(({ page }) => page))];
    const layout = value(await api.layout({ bytes: file.bytes, pages, forSigning: true, includeRules: fields.some(({ kind }) => kind === 'signature') }));
    const byPage = new Map(layout.map((page) => [page.page, page]));
    return fields.map((field) => {
      const page = byPage.get(field.page);
      const { x, y, width, height } = field;
      const rect = page && avoidPrintedText({ rect: { x, y, width, height }, kind: field.kind, page });
      if (!rect) throw new CommandRefusal('INPUT', 'There is no clear writing space near this field. Use pdf.find_text to choose another location.');
      return { ...field, ...rect };
    });
  };
}

type ReadLayout = (pages: number[] | undefined, lineOffset: number | undefined) => Promise<PdfPageLayout[]>;

/** One page's share of the window: skip `start` of its lines, then list `count`. */
async function pageWindow(read: ReadLayout, { omittedLines: _omitted, skippedLines: _skipped, lines, ...page }: PdfPageLayout,
  { start, count, total }: { start: number; count: number; total: number }): Promise<PdfPageLayout> {
  // A page's first read holds only its first window, so lines past that are read again.
  const shown = count && start + count > lines.length
    ? (await read([page.page], start))[0]!.lines.slice(0, count) : lines.slice(start, start + count);
  const left = total - start - count;
  return { ...page, lines: shown, ...(start && { skippedLines: start }), ...(left && { omittedLines: left }) };
}

/** The listed blank lines run across the searched pages: skip `lineOffset` of them, then list one window. */
async function lineWindow(read: ReadLayout, pages: number[] | undefined, lineOffset = 0) {
  // One page is already windowed by its reader.
  if (pages?.length === 1) return read(pages, lineOffset || undefined);
  let skip = lineOffset;
  let room = pdfLinePageSize;
  const listed: PdfPageLayout[] = [];
  for (const page of await read(pages, undefined)) {
    const total = page.lines.length + (page.omittedLines ?? 0);
    const start = Math.min(skip, total);
    const count = Math.min(room, total - start);
    skip -= start;
    room -= count;
    listed.push(await pageWindow(read, page, { start, count, total }));
  }
  return listed;
}

export function signingLayout(api: PdfApi, read: ReadPdf, blanks: ReturnType<typeof createBlankCache>): PdfSigningService['layout'] {
  return async ({ id, pages, includeRules, lineOffset }) => {
    const file = await requireFile(read, id);
    const readLayout: ReadLayout = async (pages, lineOffset) =>
      value(await api.layout({ bytes: file.bytes, pages, includeRules, lineOffset, forSigning: includeRules !== false }));
    // Keep the same window as the search command so unlisted IDs never evict listed ones.
    return blanks.remember(id, await lineWindow(readLayout, pages, lineOffset));
  };
}

/** True when the draft is the signed result of finishing this revision. */
export function isSignedFrom({ revision, signedCopy }: PdfSigningDraft, finished: number) {
  return Boolean(signedCopy) && revision === finished + 1;
}

/** Signing progress for the PDFs list. Never includes signature appearances or values. */
export function signingSummary({ fields, signedCopy }: PdfSigningDraft) {
  const pending = signedCopy ? 0 : fields.filter(({ value }) => !value).length;
  return { fields: fields.length, pending, ...(signedCopy ? { signedCopyId: signedCopy.id } : {}) };
}

export function requireExpectedSignature(saved: PdfSignatureAppearance | null, expectedAppearance?: string) {
  if (expectedAppearance !== undefined && expectedAppearance !== appearanceKey(saved)) throw new CommandRefusal('INPUT', 'The saved signature changed. Review the draft again.');
  return saved;
}

export async function signedPdfBytes({ api, file, draft, values, includeCertificate, certificate }: {
  api: PdfApi; file: PdfLibraryFile; draft: PdfSigningDraft; certificate: PdfSigningCertificate;
} & Pick<Parameters<PdfSigningBridge['finish']>[0], 'values' | 'includeCertificate'>) {
  const input = values && Object.keys(values).length ? value(await api.fillForm({ bytes: file.bytes, values })) : file.bytes;
  return value(await api.signCopy({ bytes: input, fields: draft.fields, appearances: draft.appearances, certificate, includeCertificate }));
}

export function signedPdfName(name: string) {
  return name.replace(/\.pdf$/iu, '').slice(0, 229) + '-signed.pdf';
}
