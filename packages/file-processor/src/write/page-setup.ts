import { defaultTreeAdapter, parseFragment, serialize, type DefaultTreeAdapterTypes as Ast } from 'parse5';
import { FileProcessingError } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { cleanDocxHtml } from '../read/docx-html.js';
import { rewriteFonts } from './font-names.js';
import type { WriteBudget } from '../base/write-budget.js';

const paper = {
  letter: { width: 612, height: 792 },
  legal: { width: 612, height: 1008 },
  a4: { width: 595.3, height: 841.9 },
} as const;
const marginPresets = { narrow: 28, normal: 51, wide: 74 };

export interface RichPageSetup {
  readonly size?: keyof typeof paper;
  readonly orientation?: 'portrait' | 'landscape';
  /** Page margins in points, either uniform or individually specified. */
  readonly margins?: number | { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  readonly headerHtml?: string;
  readonly footerHtml?: string;
}

type PagedDocument = { readonly html: string; readonly title?: string; readonly page?: RichPageSetup };
type Margins = [left: number, top: number, right: number, bottom: number];
type PreparedPage = {
  width: number; height: number; orientation: NonNullable<RichPageSetup['orientation']>;
  margins: Margins; header: string; footer: string; body: string; configured: boolean;
};

function attr(node: Ast.Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value;
}

function marginValues(margins: NonNullable<RichPageSetup['margins']>): Margins {
  if (typeof margins === 'number') return [margins, margins, margins, margins];
  return [margins.left, margins.top, margins.right, margins.bottom];
}

function validateMargins({ margins, width, height }: Pick<PreparedPage, 'margins' | 'width' | 'height'>): void {
  const [left, top, right, bottom] = margins;
  // A malformed setup can otherwise give the layout library an unusable content box.
  if (!margins.every(value => Number.isFinite(value) && value >= 0) || left + right >= width || top + bottom >= height) {
    throw new FileProcessingError({ code: 'denied', message: 'Page margins must leave a positive content area.' });
  }
}

function readSetup(fragment: Ast.DocumentFragment) {
  const elements = fragment.childNodes.filter(defaultTreeAdapter.isElementNode);
  const metadata = elements.find(element => attr(element, 'data-page-size') !== undefined);
  const header = elements.find(element => attr(element, 'data-page-region') === 'header');
  const footer = elements.find(element => attr(element, 'data-page-region') === 'footer');
  const removed = new Set([metadata, header, footer]);
  fragment.childNodes = fragment.childNodes.filter(node => !removed.has(node as Ast.Element));
  const size = metadata && attr(metadata, 'data-page-size') as RichPageSetup['size'];
  const orientation = metadata && attr(metadata, 'data-orientation') as RichPageSetup['orientation'];
  const margin = metadata && attr(metadata, 'data-page-margin') as keyof typeof marginPresets | undefined;
  return { size, orientation, margin, header, footer, configured: Boolean(metadata || header || footer) };
}

function formatParagraph(node: Ast.Element): void {
  const style = attr(node, 'data-paragraph-style');
  // Only the two editor heading presets can affect export formatting.
  if (style === undefined) return;
  const existing = attr(node, 'style') ?? '';
  const preset = style === 'title' ? 'font-size: 24pt; font-weight: bold' : 'font-size: 16pt';
  node.attrs = node.attrs.filter(attribute => attribute.name !== 'style');
  node.attrs.push({ name: 'style', value: existing ? `${existing}; ${preset}` : preset });
}

function formatBreak(child: Ast.Element, format: 'docx' | 'pdf'): void {
  // Emit only converter-owned break markers. Never pass through caller-defined converter directives.
  child.attrs = format === 'docx' ? [{ name: 'class', value: 'page-break' }]
    : [{ name: 'data-pdfmake', value: '{"pageBreak":"after"}' }];
  child.childNodes = [];
  if (format === 'pdf') defaultTreeAdapter.insertText(child, ' ');
}

function formatBody(parent: Ast.ParentNode, format: 'docx' | 'pdf'): void {
  for (const child of parent.childNodes.filter(defaultTreeAdapter.isElementNode)) {
    if (attr(child, 'data-page-break') !== undefined) {
      formatBreak(child, format);
    } else {
      formatParagraph(child);
      formatBody(child, format);
    }
  }
}

type RegionSource = { input: string | undefined; node: Ast.Element | undefined; budget: WriteBudget; format: 'docx' | 'pdf' };

function region({ input, node, budget, format }: RegionSource): string {
  if (input !== undefined) {
    const fragment = parseFragment(cleanDocxHtml({ source: input, maxBlocks: budget.maxBlocks, externalLinks: true }));
    rewriteFonts(fragment, format);
    return serialize(fragment);
  }
  if (!node) return '';
  rewriteFonts(node, format);
  const inline = serialize(node);
  // The editor's region is inline text with breaks. Outside a paragraph the Word writer makes each break a blank line.
  return node.childNodes.some(child => child.nodeName === 'br') ? `<p>${inline}</p>` : inline;
}

function pageGeometry(page: RichPageSetup, embedded: ReturnType<typeof readSetup>) {
  const requested = page.size ?? embedded.size ?? 'letter';
  // JavaScript callers can pass paper names outside the declared union.
  if (!Object.hasOwn(paper, requested)) throw new FileProcessingError({ code: 'denied', message: 'The paper size is unsupported.' });
  const { width, height } = paper[requested];
  const orientation = page.orientation ?? embedded.orientation ?? 'portrait';
  // Both writers need a concrete orientation to calculate the printable rectangle.
  if (!['portrait', 'landscape'].includes(orientation)) {
    throw new FileProcessingError({ code: 'denied', message: 'The page orientation is unsupported.' });
  }
  const margins = marginValues(page.margins ?? marginPresets[embedded.margin ?? 'normal']);
  const actual = orientation === 'landscape' ? { width: height, height: width } : { width, height };
  validateMargins({ ...actual, margins });
  return { width, height, orientation, margins };
}

function checkInputSize(document: PagedDocument, budget: WriteBudget, format: 'docx' | 'pdf'): void {
  const { html, title, page = {} } = document;
  const bytes = [html, title, page.headerHtml, page.footerHtml].reduce((count, value) => count + Buffer.byteLength(value ?? ''), 0);
  const label = format === 'docx' ? 'Word' : 'PDF';
  requireWithin({ count: bytes, max: budget.maxInputBytes, message: `The ${label} HTML source exceeds the input byte limit.` });
}

export function preparePagedHtml(
  { document, budget, format }: { document: PagedDocument; budget: WriteBudget; format: 'docx' | 'pdf' },
): PreparedPage {
  checkInputSize(document, budget, format);
  const { html, page = {} } = document;
  // Conversion can fetch images. Allow only verified inline raster data, and strip active HTML and CSS.
  // Links are not fetched, so web and mail links stay.
  const fragment = parseFragment(cleanDocxHtml({ source: html, maxBlocks: budget.maxBlocks, paged: true, externalLinks: true }));
  const embedded = readSetup(fragment);
  const geometry = pageGeometry(page, embedded);
  formatBody(fragment, format);
  rewriteFonts(fragment, format);
  return { ...geometry, body: serialize(fragment), configured: Boolean(document.page || embedded.configured),
    header: region({ input: page.headerHtml, node: embedded.header, budget, format }),
    footer: region({ input: page.footerHtml, node: embedded.footer, budget, format }) };
}
