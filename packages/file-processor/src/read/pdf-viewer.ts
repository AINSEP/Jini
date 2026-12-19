import type { getDocumentProxy } from 'unpdf';
import { FileProcessingError, type FileReadLimits } from '../base/contracts.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
export { findPdfSignatureLines, type PdfSigningSuggestion } from './pdf-signature-lines.js';

export type PdfViewerDocument = Awaited<ReturnType<typeof getDocumentProxy>>;
type ViewerPage = Awaited<ReturnType<PdfViewerDocument['getPage']>>;
type ViewerItems = Awaited<ReturnType<ViewerPage['getTextContent']>>['items'];
type ViewerViewport = ReturnType<ViewerPage['getViewport']>;
type TextItem = Extract<ViewerItems[number], { str: string }>;
type Matrix = readonly [number, number, number, number, number, number];

export interface PdfViewerFailure {
  readonly kind: 'unsupported';
  readonly reason: 'encrypted' | 'permission-restricted' | 'malformed';
}

export interface PdfViewerBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfViewerLine {
  readonly source: 'rule' | 'underscore';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly near?: string;
  readonly blank?: string;
}

export interface PdfViewerPathOperators {
  readonly save: number;
  readonly restore: number;
  readonly transform: number;
  readonly constructPath: number;
  readonly endPath: number;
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

function ruleBounds(viewport: ViewerViewport, [a, b, c, d, e, f]: Matrix, bounds: ArrayLike<number>): PdfViewerLine[] {
  const [minX, minY, maxX, maxY] = Array.from(bounds) as [number, number, number, number];
  const transform = (x: number, y: number) => viewport.convertToViewportPoint(a * x + c * y + e, b * x + d * y + f) as [number, number];
  const [x1, y1] = transform(minX, minY);
  const [x2, y2] = transform(maxX, maxY);
  const width = Math.abs(x2 - x1) / viewport.width;
  // Only thin horizontal paths of useful writing width qualify as rules.
  if (!Number.isFinite(width) || width < 0.06 || Math.abs(y2 - y1) / viewport.height > 0.006) return [];
  return [{ source: 'rule', x: round(Math.min(x1, x2) / viewport.width),
    y: round(Math.max(y1, y2) / viewport.height), width: round(width) }];
}

async function pageRules(page: ViewerPage, viewport: ViewerViewport, ops: PdfViewerPathOperators) {
  const { fnArray, argsArray } = await page.getOperatorList();
  const lines: PdfViewerLine[] = [];
  const stack: Matrix[] = [];
  let transform = identity;
  for (let index = 0; index < fnArray.length && lines.length < 120; index++) {
    const args = argsArray[index] as unknown[];
    switch (fnArray[index]) {
      case ops.save: stack.push(transform); break;
      case ops.restore: transform = stack.pop() ?? identity; break;
      case ops.transform: transform = compose(transform, args as unknown as Matrix); break;
      case ops.constructPath:
        // A clipping or unpainted path may end without drawing a visible rule.
        if (args[0] !== ops.endPath && args[2]) lines.push(...ruleBounds(viewport, transform, args[2] as ArrayLike<number>));
        break;
    }
  }
  return lines;
}

type ViewerRun = PdfViewerBounds & { text: string };

function printedAndBlankRuns(run: ViewerRun) {
  const bounds: PdfViewerBounds[] = [];
  const lines: PdfViewerLine[] = [];
  const widthAt = (offset: number) => run.width * offset / run.text.length;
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
      y: round(run.y + run.height), width: round(widthAt(match[0].length)), blank: match[0], near: run.text.slice(0, 80) });
    start = end + match[0].length;
  }
  return { bounds, lines };
}

export async function readPdfViewerLayout(page: ViewerPage, ops?: PdfViewerPathOperators, forSigning = false) {
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const runs = items.flatMap(item => 'str' in item ? viewerRun(item, viewport, page.userUnit) : []);
  const text = runs.slice(0, 400);
  const lines = text.flatMap(run => printedAndBlankRuns(run).lines);
  if (ops) lines.push(...await pageRules(page, viewport, ops));
  return { page: page.pageNumber, width: viewport.width, height: viewport.height, text,
    lines: lines.sort((a, b) => a.y - b.y || a.x - b.x),
    ...(forSigning ? { placementText: runs.flatMap(run => printedAndBlankRuns(run).bounds) } : {}) };
}

export function pdfViewerFailure(error: unknown): PdfViewerFailure {
  return { kind: 'unsupported', reason: error instanceof Error && error.name === 'PasswordException' ? 'encrypted' : 'malformed' };
}

/** Supply a PDF.js loading task backed by the browser host's worker and assets. */
export function createPdfViewerReader(load: PdfViewerLoader, operators?: PdfViewerPathOperators) {
  return {
    async open({ bytes, limits }: { bytes: Uint8Array; limits?: Partial<FileReadLimits> }) {
      requireWithin({ count: bytes.length, max: resolveLimits(limits ?? {}).maxInputBytes,
        message: 'The PDF exceeds the input byte limit.' });
      let task: ReturnType<PdfViewerLoader> | undefined;
      try {
        // A worker can transfer its input. Keep the caller's byte view intact.
        task = load(Uint8Array.from(bytes));
        const doc = await task.promise;
        if (await doc.getPermissions() !== null) {
          await task.destroy();
          return { kind: 'unsupported', reason: 'permission-restricted' } as const;
        }
        return { kind: 'ok', value: {
          pageCount: doc.numPages,
          close: () => task!.destroy(),
          async text({ page }: { page: number }) {
            requirePdfViewerPage(page, doc.numPages);
            const selected = await doc.getPage(page);
            return { page, text: viewerPdfText((await selected.getTextContent()).items) };
          },
          async layout({ page, includeRules = true, forSigning = false }: { page: number; includeRules?: boolean; forSigning?: boolean }) {
            requirePdfViewerPage(page, doc.numPages);
            return readPdfViewerLayout(await doc.getPage(page), includeRules ? operators : undefined, forSigning);
          },
        } } as const;
      } catch (error) {
        // A broken worker can reject its close promise as well as its loading promise.
        await task?.destroy().catch(() => {});
        return pdfViewerFailure(error);
      }
    },
  };
}

export function requirePdfViewerPage(page: number, total: number): void {
  if (!Number.isSafeInteger(page) || page < 1 || page > total) {
    throw new FileProcessingError({ code: 'denied', message: 'Select a PDF page within the document.' });
  }
}
