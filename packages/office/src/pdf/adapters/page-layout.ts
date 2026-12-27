import { StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import { closestOnRow } from '../signing-placement.js';
import { pdfLinePageSize } from '../layout-limits.js';
import { lineWorkBatch, orderPageLines, yieldLineWork } from './page-line-order.js';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PdfLayoutLine, PdfLayoutText, PdfPageLayout, PdfSigningRect } from '../index.js';

/** Operator codes needed to follow the transform stack and find painted paths. */
export interface PdfPathOperators {
  readonly save: number; readonly restore: number; readonly transform: number;
  readonly constructPath: number; readonly endPath: number;
  /** Paint operators that draw an outline. A small filled square without one is a bullet, not a checkbox. */
  readonly outlinePaints?: ReadonlySet<number>;
}

type Matrix = [number, number, number, number, number, number];
const identity: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const;
const round = (value: number) => Math.round(value * 10_000) / 10_000;
const maxText = 400;

type TextRun = PdfLayoutText & { fontFamily?: string | undefined };

// pdf-lib's StandardFonts enum and @pdf-lib/standard-fonts' FontNames enum hold the same strings,
// but TypeScript treats them as unrelated enums, so the conversion goes through unknown.
type FontName = Parameters<typeof StandardFontEmbedder.for>[0];
const standardFaces = [StandardFonts.Helvetica, StandardFonts.TimesRoman, StandardFonts.Courier]
  .map((face) => StandardFontEmbedder.for(face as unknown as FontName));

function advanceByIndex(run: TextRun, index: number) {
  const fallback = () => run.width * index / Math.max(1, run.text.length);
  const face = run.fontFamily === 'monospace' ? standardFaces[2]! : run.fontFamily === 'serif' ? standardFaces[1]! : standardFaces[0]!;
  try {
    const total = face.widthOfTextAtSize(run.text, 1);
    return total ? run.width * face.widthOfTextAtSize(run.text.slice(0, index), 1) / total : fallback();
  } catch (error) {
    if (error instanceof Error) return fallback();
    throw error;
  }
}

function printedBoxes(run: TextRun): PdfSigningRect[] {
  // A run can contain both the label and its writing line. Only the underscores
  // are a guide, not the text immediately before or after them.
  const segments = [...run.text.matchAll(/_{3,}/gu)];
  if (!segments.length || run.width < run.height / 2) return [run];
  const boxes = [];
  let start = 0;
  for (const segment of [...segments, { index: run.text.length, 0: '' }]) {
    const content = run.text.slice(start, segment.index);
    if (content.trim()) {
      const left = advanceByIndex(run, start + content.search(/\S/u));
      const right = advanceByIndex(run, start + content.trimEnd().length);
      boxes.push({ x: run.x + left, y: run.y, width: right - left, height: run.height });
    }
    start = segment.index + segment[0].length;
  }
  return boxes;
}

/** Text runs on one page, in reading order, as fractions of the rotated page from the top-left. */
async function pageText(page: PDFPageProxy, limit: number): Promise<TextRun[]> {
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const runs: TextRun[] = [];
  for (const item of items) {
    if (!('str' in item) || !item.str.trim() || runs.length >= limit) continue;
    const [a, b, , , tx, ty] = item.transform as Matrix;
    const scale = Math.hypot(a, b);
    if (!scale) continue;
    const [x, y] = viewport.convertToViewportPoint(tx, ty) as [number, number];
    const [endX, endY] = viewport.convertToViewportPoint(tx + a * item.width / scale, ty + b * item.width / scale) as [number, number];
    const size = item.height * page.userUnit;
    // Text that runs down the rotated page gets its box from the vertical extent instead.
    const box = Math.abs(endX - x) >= Math.abs(endY - y)
      ? { x: Math.min(x, endX), y: y - size, width: Math.abs(endX - x), height: size }
      : { x: x - size, y: Math.min(y, endY), width: size, height: Math.abs(endY - y) };
    runs.push({ text: item.str.trim(), fontFamily: styles[item.fontName]?.fontFamily, x: round(Math.max(0, box.x) / viewport.width), y: round(Math.max(0, box.y) / viewport.height),
      width: round(box.width / viewport.width), height: round(box.height / viewport.height) });
  }
  return runs;
}

/** Underscore blanks like "Signature: ________", located inside their text run. */
function underscoreLines(runs: readonly TextRun[]): PdfLayoutLine[] {
  const lines: PdfLayoutLine[] = [];
  for (const run of runs) {
    let blankIndex = 0;
    for (const match of run.text.matchAll(/_{3,}/gu)) {
      const start = advanceByIndex(run, match.index ?? 0);
      const end = advanceByIndex(run, (match.index ?? 0) + match[0].length);
      lines.push({ source: 'underscore', x: round(run.x + start), y: round(run.y + run.height),
        width: round(end - start), blank: match[0], blankIndex, near: run.text.slice(0, 80) });
      blankIndex++;
    }
  }
  return lines;
}

const checkboxGlyph = /[☐□❏❐❑❒]|\[\s?\]/gu;

/** Checkboxes typed as text, such as "[ ] Yes". The box is as wide as the text is tall. */
function glyphBoxes(runs: readonly TextRun[], aspect: number): PdfLayoutLine[] {
  return runs.flatMap((run) => [...run.text.matchAll(checkboxGlyph)].map((match) => ({
    source: 'checkbox' as const, x: round(run.x + advanceByIndex(run, match.index)), y: round(run.y + run.height),
    width: round(run.height * aspect), height: run.height, near: run.text.slice(match.index).slice(0, 80) })));
}

/** The text printed closest to a drawn box on its row, so each box can be told apart by its label. */
function besideText(box: PdfLayoutLine, runs: readonly TextRun[]) {
  const closest = closestOnRow({ ...box, height: box.height ?? 0 }, runs);
  return closest && { near: closest.text.slice(0, 80) };
}

type Viewport = ReturnType<PDFPageProxy['getViewport']>;

/** Roughly square, between 6 and 20 points a side. */
function isCheckboxSize(across: number, down: number) {
  return Math.min(across, down) >= 6 && Math.max(across, down) <= 20 && Math.abs(across - down) <= 1.5;
}

// A small outlined square is a checkbox instead of a rule line.
/** A painted path's box as a rule line when it is thin, horizontal and at least 6% of the page wide. */
function paintedLine({ viewport, ctm, minMax, outlined }: { viewport: Viewport; ctm: Matrix; minMax: ArrayLike<number>; outlined: boolean }): PdfLayoutLine | undefined {
  const [minX = 0, minY = 0, maxX = 0, maxY = 0] = Array.from(minMax);
  const [[x1, y1], [x2, y2]] = [apply(ctm, minX, minY), apply(ctm, maxX, maxY)]
    .map(([x, y]) => viewport.convertToViewportPoint(x, y) as [number, number]) as [[number, number], [number, number]];
  const [across, down] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  const width = across / viewport.width;
  const position = { x: round(Math.min(x1, x2) / viewport.width), y: round(Math.max(y1, y2) / viewport.height), width: round(width) };
  if (outlined && isCheckboxSize(across, down)) return { source: 'checkbox', ...position, height: round(down / viewport.height) };
  if (width < 0.06 || down / viewport.height > 0.006) return undefined;
  return { source: 'rule', ...position };
}

function paintedLines({ viewport, ctm, args, ops }: { viewport: Viewport; ctm: Matrix; args: unknown[]; ops: PdfPathOperators }) {
  if (args[0] === ops.endPath || !args[2]) return [];
  const outlined = ops.outlinePaints?.has(args[0] as number) ?? false;
  const line = paintedLine({ viewport, ctm, minMax: args[2] as ArrayLike<number>, outlined });
  return line ? [line] : [];
}

/** Thin horizontal painted paths (rule lines and thin filled boxes) at least 6% of the page wide. */
async function ruleLines({ page, ops }: { page: PDFPageProxy; ops: PdfPathOperators }): Promise<PdfLayoutLine[]> {
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const stack: Matrix[] = [];
  let ctm = identity;
  const lines: PdfLayoutLine[] = [];
  for (let index = 0; index < fnArray.length; index++) {
    // Painted pages can contain far more operators than the output window can show.
    if (index > 0 && index % lineWorkBatch === 0) await yieldLineWork();
    const fn = fnArray[index];
    const args = argsArray[index] as unknown[];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? identity;
    else if (fn === ops.transform) ctm = multiply(ctm, args as Matrix);
    else if (fn === ops.constructPath) lines.push(...paintedLines({ viewport, ctm, args, ops }));
  }
  return lines;
}

function lineWindow(lines: PdfLayoutLine[], offset: number) {
  const skippedLines = Math.min(lines.length, offset);
  const visible = lines.slice(skippedLines, skippedLines + pdfLinePageSize);
  const omittedLines = lines.length - skippedLines - visible.length;
  return { lines: visible, ...(skippedLines && { skippedLines }), ...(omittedLines && { omittedLines }) };
}

export async function readPageLayout({ page, ops, forSigning, lineOffset = 0 }: {
  page: PDFPageProxy; ops?: PdfPathOperators | undefined; forSigning?: boolean | undefined; lineOffset?: number | undefined;
}): Promise<PdfPageLayout> {
  const runs = await pageText(page, forSigning ? Infinity : maxText);
  const text = runs.slice(0, maxText);
  const painted = ops ? await ruleLines({ page, ops }) : [];
  const { width, height } = page.getViewport({ scale: 1 });
  // A box can be painted twice (fill, then outline). Keep one of each position.
  const lines = await orderPageLines([underscoreLines(runs), painted, glyphBoxes(runs, height / width)]);
  const window = lineWindow(lines, lineOffset);
  // Painted boxes are unlimited until the window, so only the listed ones are searched for a label.
  const labelled = window.lines.map((line) => line.source === 'checkbox' && line.near === undefined ? { ...line, ...besideText(line, text) } : line);
  return { page: page.pageNumber, height, text: text.map(({ fontFamily: _family, ...run }) => run),
    ...window, lines: labelled,
    ...(forSigning && { placementText: runs.flatMap(printedBoxes) }) };
}
