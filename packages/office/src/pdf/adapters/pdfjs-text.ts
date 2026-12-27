import { detectPageSignatures } from './signing-text.js';
import { readPageLayout, type PdfPathOperators } from './page-layout.js';
import type { PdfSigningSuggestion } from '../signing.js';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { unsupported, type PdfBytes, type PdfFailure, type PdfResult, type PdfTextInput, type PdfTextPort } from '../index.js';
import { allPages, pageSelection } from './pages.js';

type Action<T> = (input: { doc: PDFDocumentProxy }) => Promise<PdfResult<T>>;
type Load = (input: PdfBytes) => PDFDocumentLoadingTask;

export function pdfJsFailure({ error }: { error: unknown }): PdfFailure {
  const name = error instanceof Error ? error.name : '';
  if (name === 'PasswordException') return unsupported({ reason: 'encrypted' });
  return unsupported({ reason: 'malformed' });
}

export async function readPageText({ page }: { page: PDFPageProxy }): Promise<string> {
  const { items } = await page.getTextContent();
  let text = '';
  let separator = '';
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      text += separator + item.str;
      separator = !/\s$/u.test(item.str) ? ' ' : '';
    }
    if (item.hasEOL) separator = '\n';
  }
  return text.trim();
}

async function withText<T>({ input, load, action }: { input: PdfBytes; load: Load; action: Action<T> }): Promise<PdfResult<T>> {
  let task: PDFDocumentLoadingTask | undefined;
  try {
    task = load(input);
    return await action({ doc: await task.promise });
  } catch (error) {
    return pdfJsFailure({ error });
  } finally {
    await task?.destroy().catch(() => {});
  }
}

async function profile({ doc, imageOperators, readText }: { doc: PDFDocumentProxy; imageOperators: ReadonlySet<number>; readText: PageTextReader }) {
  for (let page = 1; page <= doc.numPages; page++) {
    if (await readText({ page: await doc.getPage(page) })) return { hasTextLayer: true, scanned: false };
  }
  for (let page = 1; page <= doc.numPages; page++) {
    const operators = await (await doc.getPage(page)).getOperatorList();
    if (operators.fnArray.some((op) => imageOperators.has(op))) return { hasTextLayer: false, scanned: true };
  }
  return { hasTextLayer: false, scanned: false };
}

async function extract({ doc, readText, pages = allPages({ pageCount: doc.numPages }) }: { doc: PDFDocumentProxy; pages?: PdfTextInput['pages']; readText: PageTextReader }) {
  const invalid = pageSelection({ pages, pageCount: doc.numPages });
  if (invalid) return invalid;
  const output = [];
  for (const page of pages) output.push({ page, text: await readText({ page: await doc.getPage(page) }) });
  if (!output.some(({ text }) => text.length)) return unsupported({ reason: 'no-text-layer' });
  return { kind: 'ok' as const, value: output };
}

export type PageTextReader = typeof readPageText;

export function createPdfJsText({ load, imageOperators, pathOperators, readText = readPageText }: { load: Load; imageOperators: ReadonlySet<number>; pathOperators?: PdfPathOperators; readText?: PageTextReader | undefined }): PdfTextPort {
  return {
    layout: (input) => withText({ input, load, action: async ({ doc }) => {
      const pages = input.pages ?? allPages({ pageCount: doc.numPages });
      const invalid = pageSelection({ pages, pageCount: doc.numPages });
      if (invalid) return invalid;
      const value = [];
      for (const page of pages) value.push(await readPageLayout({ page: await doc.getPage(page), ops: input.includeRules === false ? undefined : pathOperators,
        forSigning: input.forSigning, lineOffset: input.lineOffset }));
      return { kind: 'ok', value };
    } }),
    signatureLines: (input) => withText({ input, load, action: async ({ doc }) => {
      const suggestions: PdfSigningSuggestion[] = [];
      for (let page = 1; page <= doc.numPages; page++) {
        suggestions.push(...await detectPageSignatures({ page: await doc.getPage(page), limit: Number.POSITIVE_INFINITY, ops: pathOperators }));
      }
      return { kind: 'ok', value: suggestions };
    } }),
    profile: (input) => withText({ input, load, action: async ({ doc }) =>
      ({ kind: 'ok', value: await profile({ doc, imageOperators, readText }) }) }),
    extractText: (input) => withText({ input, load, action: ({ doc }) => extract({ doc, pages: input.pages, readText }) }),
  };
}
