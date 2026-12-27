import { createHash } from 'node:crypto';
import { closestOnRow } from '../signing-placement.js';
import type { PdfLayoutLine, PdfPageLayout, PdfSigningFieldInput } from '../index.js';

export function blankId(id: string, page: number, { x, y, width }: PdfLayoutLine) {
  return 'blank-' + createHash('sha256').update(JSON.stringify([id, page, x, y, width])).digest('hex').slice(0, 20);
}

type Position = Pick<PdfSigningFieldInput, 'page' | 'x' | 'y' | 'width' | 'height' | 'blank'>;
type LocatedBlank = { position: Position; page: PdfPageLayout; checkbox: boolean; caption?: string | undefined };

function lineSize({ text, height = 792 }: PdfPageLayout, line: PdfLayoutLine) {
  const gap = (run: PdfPageLayout['text'][number]) => Math.abs(run.y + run.height - line.y) +
    Math.max(0, line.x - run.x - run.width, run.x - line.x - line.width) / 4;
  const nearest = [...text].filter(({ height }) => height > 0).sort((a, b) => gap(a) - gap(b))[0];
  return nearest && gap(nearest) < 0.06 ? Math.min(30, Math.max(5, nearest.height * height)) : 11;
}

/** The printed words that introduce one underscore blank; a text run can hold several. */
function captionInRun(page: PdfPageLayout, line: PdfLayoutLine) {
  if (line.source !== 'underscore' || !line.near) return;
  const index = line.blankIndex ?? page.lines.filter(({ source, near, y }) => source === line.source && near === line.near && y === line.y).indexOf(line);
  const parts = line.near.split(/_{3,}/u).map((part) => part.trim());
  return parts[index] || parts[index + 1] || undefined;
}

/** A label is often a separate text run to the left of the line it introduces. */
function captionOf(page: PdfPageLayout, line: PdfLayoutLine) {
  const inRun = captionInRun(page, line);
  if (inRun || line.source === 'checkbox') return inRun;
  const labels = page.text.filter((run) => run.x < line.x && !/_{3,}/u.test(run.text));
  return closestOnRow({ ...line, height: 0.012 }, labels)?.text.trim();
}

function onLine(id: string, page: PdfPageLayout, line: PdfLayoutLine): Position | undefined {
  const { height: points = 792, page: number } = page;
  const { x, width } = line;
  const fontSize = lineSize(page, line);
  const blank = { id: blankId(id, number, line), fontSize };
  // A printed checkbox is its own writing area: the mark goes exactly inside it.
  if (line.source === 'checkbox') return { page: number, x, y: line.y - line.height!, width, height: line.height!, blank };
  const bottom = line.y + (line.source === 'underscore' ? fontSize * 0.125 / points : 0);
  if (x < 0 || x >= 1 || width <= 0 || bottom <= 0 || bottom > 1) return;
  const height = Math.min(bottom, (fontSize + 4) / points);
  return { page: number, x, y: bottom - height, width: Math.min(width, 1 - x), height,
    blank };
}

function rememberBlank(found: Map<string, LocatedBlank>, id: string, page: PdfPageLayout, line: PdfLayoutLine) {
  const position = onLine(id, page, line);
  if (!position) return;
  const blank = position.blank!.id;
  // Refresh hits and evict the oldest entry so a newly returned page never loses all its IDs.
  found.delete(blank);
  if (found.size >= 12_000) found.delete(found.keys().next().value!);
  found.set(blank, { position, page, checkbox: line.source === 'checkbox', caption: captionOf(page, line) });
}

export function createBlankCache() {
  const files = new Map<string, Map<string, LocatedBlank>>();
  return {
    read: (id: string, blankId: string) => files.get(id)?.get(blankId),
    remember: (id: string, layout: PdfPageLayout[], limit = Infinity) => {
      let remaining = limit;
      const found = files.get(id) ?? new Map<string, LocatedBlank>();
      if (!files.has(id) && files.size >= 24) files.delete(files.keys().next().value!);
      files.set(id, found);
      for (const page of layout) for (const line of page.lines) {
        // Keep the same window as the search command so unlisted IDs never evict listed ones.
        if (remaining <= 0) return layout;
        remaining--;
        rememberBlank(found, id, page, line);
      }
      return layout;
    },
  };
}
