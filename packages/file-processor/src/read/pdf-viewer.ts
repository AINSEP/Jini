import type { getDocumentProxy } from 'unpdf';
import { FileProcessingError, type FileReadLimits } from '../base/contracts.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { hasPdfEnvelope } from '../base/pdf-envelope.js';
import { standardPdfTextMetrics } from './pdf-text-metrics.js';
export { findPdfSignatureLines, type PdfSigningSuggestion } from './pdf-signature-lines.js';

export type PdfViewerDocument = Awaited<ReturnType<typeof getDocumentProxy>>;
type ViewerPage = Awaited<ReturnType<PdfViewerDocument['getPage']>>;
type ViewerItems = Awaited<ReturnType<ViewerPage['getTextContent']>>['items'];
type ViewerViewport = ReturnType<ViewerPage['getViewport']>;
type TextItem = Extract<ViewerItems[number], { str: string }>;
type Matrix = readonly [number, number, number, number, number, number];

export interface PdfViewerFailure {
  readonly kind: 'unsupported';
  readonly reason: 'encrypted' | 'permission-restricted' | 'malformed' | 'no-text-layer' | 'xfa';
  readonly message: string;
}

export interface PdfViewerBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfViewerLine {
  readonly source: 'rule' | 'underscore' | 'checkbox';
  /** For all sources, `y` is the line or the bottom edge. Only checkboxes have a `height`. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height?: number;
  readonly near?: string;
  readonly blank?: string;
}

export interface PdfViewerPathOperators {
  readonly save: number;
  readonly restore: number;
  readonly transform: number;
  readonly constructPath: number;
  readonly endPath: number;
  /** Paint operators that draw an outline. A small filled square without one is a bullet, not a checkbox. */
  readonly stroke?: number;
  readonly closeStroke?: number;
  readonly fillStroke?: number;
  readonly eoFillStroke?: number;
  readonly closeFillStroke?: number;
  readonly closeEOFillStroke?: number;
}

export type PdfViewerLoader = (bytes: Uint8Array) => {
  promise: Promise<PdfViewerDocument>;
  destroy(): Promise<void>;
};

const identity: Matrix = [1, 0, 0, 1, 0, 0];

const round = (value: number) => Math.round(value * 10_000) / 10_000;

export function viewerPdfText(items: ViewerItems): string {
  let text = '';
  let separator = '';
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      text += separator + item.str;
      separator = /\s$/u.test(item.str) ? '' : ' ';
    }
    if (item.hasEOL) separator = '\n';
  }
  return text.trim();
}

function viewerRun(item: TextItem, viewport: ViewerViewport, unit: number) {
  const [a, b, , , tx, ty] = item.transform as unknown as Matrix;
  const advance = Math.hypot(a, b);
  if (!advance || !item.str.trim()) return [];
  const [x, y] = viewport.convertToViewportPoint(tx, ty) as [number, number];
  const [endX, endY] = viewport.convertToViewportPoint(tx + a * item.width / advance, ty + b * item.width / advance) as [number, number];
  const height = item.height * unit;
  // An initially horizontal run can advance vertically after page rotation.
  const bounds = Math.abs(endX - x) >= Math.abs(endY - y)
    ? { x: Math.min(x, endX), y: y - height, width: Math.abs(endX - x), height }
    : { x: x - height, y: Math.min(y, endY), width: height, height: Math.abs(endY - y) };
  return [{ text: item.str.trim(), x: round(Math.max(0, bounds.x) / viewport.width),
    y: round(Math.max(0, bounds.y) / viewport.height), width: round(bounds.width / viewport.width),
    height: round(bounds.height / viewport.height) }];
}

function compose([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

/** Roughly square, between 6 and 20 points a side. */
function isCheckboxSize(across: number, down: number) {
  return Math.min(across, down) >= 6 && Math.max(across, down) <= 20 && Math.abs(across - down) <= 1.5;
}

function paintedBounds(viewport: ViewerViewport, [a, b, c, d, e, f]: Matrix, bounds: ArrayLike<number>, outlined: boolean): PdfViewerLine[] {
  const [minX, minY, maxX, maxY] = Array.from(bounds) as [number, number, number, number];
  const transform = (x: number, y: number) => viewport.convertToViewportPoint(a * x + c * y + e, b * x + d * y + f) as [number, number];
  const [x1, y1] = transform(minX, minY);
  const [x2, y2] = transform(maxX, maxY);
  const [across, down] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  const width = across / viewport.width;
  const position = { x: round(Math.min(x1, x2) / viewport.width), y: round(Math.max(y1, y2) / viewport.height), width: round(width) };
  if (outlined && isCheckboxSize(across, down)) return [{ source: 'checkbox', ...position, height: round(down / viewport.height) }];
  // Only thin horizontal paths of useful writing width qualify as rules.
  if (!Number.isFinite(width) || width < 0.06 || down / viewport.height > 0.006) return [];
  return [{ source: 'rule', ...position }];
}

function outlinePaints(ops: PdfViewerPathOperators): ReadonlySet<unknown> {
  const { stroke, closeStroke, fillStroke, eoFillStroke, closeFillStroke, closeEOFillStroke } = ops;
  return new Set([stroke, closeStroke, fillStroke, eoFillStroke, closeFillStroke, closeEOFillStroke].filter(op => op !== undefined));
}

const checkboxGlyph = /[☐□❏❐❑❒]|\[\s?\]/gu;

/** Checkboxes typed as text, such as a box glyph or "[ ]". The box is as wide as the text is tall. */
function glyphBoxes(run: ViewerRun, measure: Measure, aspect: number): PdfViewerLine[] {
  return [...run.text.matchAll(checkboxGlyph)].map(match => ({ source: 'checkbox' as const,
    x: round(run.x + characterAdvance(run, match.index, measure)), y: round(run.y + run.height),
    width: round(run.height * aspect), height: run.height, near: run.text.slice(match.index, match.index + 80) }));
}

/** The text printed closest to a drawn box on its row, so boxes can be told apart by their labels. */
function besideText(box: PdfViewerLine, runs: readonly ViewerRun[]): PdfViewerLine {
  const top = box.y - (box.height ?? 0);
  const gap = (run: ViewerRun) => Math.max(0, run.x - box.x - box.width, box.x - run.x - run.width);
  const [nearest] = runs.filter(run => run.y < box.y && run.y + run.height > top).sort((a, b) => gap(a) - gap(b));
  return nearest ? { ...box, near: nearest.text.slice(0, 80) } : box;
}

/** A box can be painted twice (fill, then outline). Keep one checkbox per position. */
function withoutRepeatedBoxes(lines: readonly PdfViewerLine[]) {
  const unique = new Map(lines.map((line, index) =>
    [line.source === 'checkbox' ? `${line.x} ${line.y} ${line.width}` : index, line]));
  return [...unique.values()];
}

async function pageRules(page: ViewerPage, viewport: ViewerViewport, ops: PdfViewerPathOperators) {
  const { fnArray, argsArray } = await page.getOperatorList();
  const lines: PdfViewerLine[] = [];
  const stack: Matrix[] = [];
  const outlines = outlinePaints(ops);
  let transform = identity;
  for (let index = 0; index < fnArray.length && lines.length < 120; index++) {
    const args = argsArray[index] as unknown[];
    switch (fnArray[index]) {
      case ops.save: stack.push(transform); break;
      case ops.restore: transform = stack.pop() ?? identity; break;
      case ops.transform: transform = compose(transform, args as unknown as Matrix); break;
      case ops.constructPath:
        // A clipping or unpainted path may end without drawing a visible rule.
        if (args[0] !== ops.endPath && args[2]) lines.push(...paintedBounds(viewport, transform, args[2] as ArrayLike<number>, outlines.has(args[0])));
        break;
    }
  }
  return lines;
}

type ViewerRun = PdfViewerBounds & { text: string; fontFamily: string | undefined };
type Measure = Awaited<ReturnType<typeof standardPdfTextMetrics>>;

function characterAdvance(run: ViewerRun, offset: number, measure: Measure): number {
  if (measure) {
    try {
      const total = measure(run.text, run.fontFamily);
      if (total) return run.width * measure(run.text.slice(0, offset), run.fontFamily) / total;
    } catch {
      // A standard font cannot measure every Unicode code point in the rendered run.
    }
  }
  return run.width * offset / run.text.length;
}

function printedAndBlankRuns(run: ViewerRun, measure: Measure) {
  const bounds: PdfViewerBounds[] = [];
  const lines: PdfViewerLine[] = [];
  const widthAt = (offset: number) => characterAdvance(run, offset, measure);
  let start = 0;
  for (const match of [...run.text.matchAll(/_{3,}/gu), { 0: '', index: run.text.length }]) {
    const end = match.index;
    const label = run.text.slice(start, end);
    if (label.trim()) {
      const left = widthAt(start + label.search(/\S/u));
      const right = widthAt(start + label.trimEnd().length);
      bounds.push({ x: run.x + left, y: run.y, width: right - left, height: run.height });
    }
    if (match[0]) lines.push({ source: 'underscore', x: round(run.x + widthAt(end)),
      y: round(run.y + run.height), width: round(widthAt(end + match[0].length) - widthAt(end)), blank: match[0], near: run.text.slice(0, 80) });
    start = end + match[0].length;
  }
  return { bounds, lines };
}

export async function readPdfViewerLayout(page: ViewerPage, ops?: PdfViewerPathOperators, forSigning = false) {
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const runs = items.flatMap(item => 'str' in item
    ? viewerRun(item, viewport, page.userUnit).map(run => ({ ...run, fontFamily: styles[item.fontName]?.fontFamily })) : []);
  const measure = await standardPdfTextMetrics();
  const visible = runs.slice(0, 400);
  const text = visible.map(({ fontFamily: _fontFamily, ...run }) => run);
  const painted = ops ? await pageRules(page, viewport, ops) : [];
  const lines = withoutRepeatedBoxes([
    ...visible.flatMap(run => printedAndBlankRuns(run, measure).lines),
    ...painted.map(line => line.source === 'checkbox' ? besideText(line, visible) : line),
    ...visible.flatMap(run => glyphBoxes(run, measure, viewport.height / viewport.width)),
  ]);
  return { page: page.pageNumber, width: viewport.width, height: viewport.height, text,
    lines: lines.sort((a, b) => a.y - b.y || a.x - b.x),
    ...(forSigning ? { placementText: runs.flatMap(run => printedAndBlankRuns(run, measure).bounds) } : {}) };
}

const failureMessage = {
  encrypted: 'The PDF requires a password.',
  'permission-restricted': 'The PDF restricts access to its contents.',
  malformed: 'The PDF could not be opened or read.',
  'no-text-layer': 'The PDF has no selectable text on the selected pages.',
  xfa: 'This PDF requires XFA rendering without a usable AcroForm fallback.',
};

function viewerFailure(reason: PdfViewerFailure['reason']): PdfViewerFailure {
  return { kind: 'unsupported', reason, message: failureMessage[reason] };
}

export function pdfViewerFailure(error: unknown): PdfViewerFailure {
  return viewerFailure(error instanceof Error && error.name === 'PasswordException' ? 'encrypted' : 'malformed');
}

type ViewerCanvas = NonNullable<Parameters<ViewerPage['render']>[0]['canvas']>;

function chooseViewerPages(pages: readonly number[] | undefined, total: number, limit: number) {
  const count = pages?.length ?? total;
  requireWithin({ count, max: limit, message: 'The PDF selection exceeds the page limit.' });
  if (!count || (pages && new Set(pages).size !== count)) {
    throw new FileProcessingError({ code: 'denied', message: 'Select one or more unique PDF pages.' });
  }
  return pages ?? Array.from({ length: total }, (_, index) => index + 1);
}

async function viewerPageText(doc: PdfViewerDocument, page: number) {
  requirePdfViewerPage(page, doc.numPages);
  const selected = await doc.getPage(page);
  return { page, text: viewerPdfText((await selected.getTextContent()).items) };
}

async function extractViewerText(doc: PdfViewerDocument, limits: FileReadLimits, pages?: readonly number[]) {
  const selection = chooseViewerPages(pages, doc.numPages, limits.maxPages);
  const value = [];
  let size = 0;
  for (const page of selection) {
    const output = await viewerPageText(doc, page);
    size += new TextEncoder().encode(output.text).length;
    requireWithin({ count: size, max: limits.maxOutputBytes, message: 'The PDF text exceeds the output byte limit.' });
    value.push(output);
  }
  return value.some(page => page.text) ? { kind: 'ok' as const, value } : viewerFailure('no-text-layer');
}

async function viewProfile(doc: PdfViewerDocument, imageOperators: ReadonlySet<number>, maxPages: number) {
  const pages = chooseViewerPages(undefined, doc.numPages, maxPages);
  for (const page of pages) {
    if ((await viewerPageText(doc, page)).text) return { hasTextLayer: true, scanned: false };
  }
  for (const page of pages) {
    const ops = await (await doc.getPage(page)).getOperatorList();
    if (ops.fnArray.some(op => imageOperators.has(op))) return { hasTextLayer: false, scanned: true };
  }
  return { hasTextLayer: false, scanned: false };
}

async function renderToViewerCanvas(page: ViewerPage, canvas: ViewerCanvas, maxWidth: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!Number.isFinite(maxWidth) || maxWidth < 1) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF viewer width must be finite and positive.' });
  }
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(maxWidth / natural.width, 2500 / natural.width, 3600 / natural.height);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvas, viewport });
  const stop = () => task.cancel();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await task.promise;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

function viewerSession(doc: PdfViewerDocument, close: () => Promise<void>, limits: FileReadLimits, {
  pathOperators, imageOperators,
}: { pathOperators?: PdfViewerPathOperators; imageOperators: ReadonlySet<number> }) {
  return {
    pageCount: doc.numPages,
    close,
    text: ({ page }: { page: number }) => viewerPageText(doc, page),
    extractText: ({ pages }: { pages?: readonly number[] } = {}) => extractViewerText(doc, limits, pages),
    profile: () => viewProfile(doc, imageOperators, limits.maxPages),
    async layout({ page, includeRules = true, forSigning = false }: { page: number; includeRules?: boolean; forSigning?: boolean }) {
      requirePdfViewerPage(page, doc.numPages);
      return readPdfViewerLayout(await doc.getPage(page), includeRules ? pathOperators : undefined, forSigning);
    },
    async render({ page, surface, maxWidth, signal }: {
      page: number; surface: ViewerCanvas; maxWidth: number; signal?: AbortSignal;
    }) {
      requirePdfViewerPage(page, doc.numPages);
      return renderToViewerCanvas(await doc.getPage(page), surface, maxWidth, signal);
    },
  };
}

async function viewerRefusal(doc: PdfViewerDocument, bytes: Uint8Array): Promise<PdfViewerFailure | undefined> {
  if (await doc.getPermissions() !== null) return viewerFailure('permission-restricted');
  const { info } = await doc.getMetadata();
  const { IsXFAPresent: xfa, IsAcroFormPresent: acroForm } = info as { IsXFAPresent?: boolean; IsAcroFormPresent?: boolean };
  // PDF.js can suppress its XFA flag when the packet cannot render, even when the catalog requires XFA.
  if (!xfa && !acroForm) return undefined;
  try {
    const { requiresXfaRendering } = await import('./pdf-form-mode.js');
    return await requiresXfaRendering(bytes) ? viewerFailure('xfa') : undefined;
  } catch {
    // A known XFA document needs a verified fallback when the optional inspector is absent or refuses it.
    return xfa ? viewerFailure('xfa') : undefined;
  }
}

/** A broken worker can reject its close promise as well as its loading promise. */
async function closeFailedTask(task: ReturnType<PdfViewerLoader> | undefined): Promise<void> {
  try {
    await task?.destroy();
  } catch {
    // Preserve the original refusal whether teardown throws or rejects.
  }
}

/** Supply a PDF.js loading task backed by the browser host's worker and assets. */
export function createPdfViewerReader(
  load: PdfViewerLoader, pathOperators?: PdfViewerPathOperators,
  imageOperators: ReadonlySet<number> = new Set(),
) {
  return {
    async open({ bytes, limits: overrides }: { bytes: Uint8Array; limits?: Partial<FileReadLimits> }) {
      const limits = resolveLimits(overrides ?? {});
      requireWithin({ count: bytes.length, max: limits.maxInputBytes, message: 'The PDF exceeds the input byte limit.' });
      if (!hasPdfEnvelope(bytes)) return viewerFailure('malformed');
      let task: ReturnType<PdfViewerLoader> | undefined;
      try {
        // A worker can transfer its input. Keep the caller's byte view intact.
        const opened = load(Uint8Array.from(bytes));
        task = opened;
        const close = () => opened.destroy();
        const doc = await opened.promise;
        const refusal = await viewerRefusal(doc, bytes);
        if (refusal) {
          await closeFailedTask(opened);
          return refusal;
        }
        return { kind: 'ok', value: viewerSession(doc, close, limits,
          { imageOperators, ...(pathOperators ? { pathOperators } : {}) }) } as const;
      } catch (error) {
        await closeFailedTask(task);
        return pdfViewerFailure(error);
      }
    },
  };
}

function requirePdfViewerPage(page: number, total: number): void {
  if (!Number.isSafeInteger(page) || page < 1 || page > total) {
    throw new FileProcessingError({ code: 'denied', message: 'Select a PDF page within the document.' });
  }
}
