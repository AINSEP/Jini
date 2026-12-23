import type { PdfPageLayout } from './form-types.js';
import type { PdfSigningKind, PdfSigningRect } from './signing.js';

const right = (rect: PdfSigningRect) => rect.x + rect.width;
const bottom = (rect: PdfSigningRect) => rect.y + rect.height;
const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
const intersects = (a: PdfSigningRect, b: PdfSigningRect) =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

/** The run sharing the box's row that is printed closest to it. Here `y` is the box's bottom edge. */
export function closestOnRow<T extends PdfSigningRect>(box: PdfSigningRect, runs: readonly T[]): T | undefined {
  const top = box.y - box.height;
  const gap = (run: T) => Math.max(0, run.x - right(box), box.x - right(run));
  let closest: T | undefined;
  for (const run of runs) {
    if (run.y < box.y && bottom(run) > top && (!closest || gap(run) < gap(closest))) closest = run;
  }
  return closest;
}

function freeSpans({ y, height, min, max, boxes }: {
  y: number; height: number; min: number; max: number; boxes: readonly PdfSigningRect[];
}) {
  const spans: { start: number; end: number }[] = [];
  let start = min;
  for (const box of boxes) {
    if (box.y >= y + height || bottom(box) <= y || right(box) <= start) continue;
    if (box.x >= max) break;
    if (box.x > start) spans.push({ start, end: box.x });
    start = right(box);
  }
  if (start < max) spans.push({ start, end: max });
  return spans;
}

function onRow({ rect, boxes, min, max, minWidth }: {
  rect: PdfSigningRect; boxes: readonly PdfSigningRect[]; min: number; max: number; minWidth: number;
}) {
  const candidates = freeSpans({ ...rect, min, max, boxes }).flatMap(({ start, end }) => {
    if (end - start + 1e-9 < minWidth) return [];
    const width = Math.min(rect.width, end - start);
    const x = Math.max(start, Math.min(rect.x, end - width));
    return [{ ...rect, x, width }];
  });
  return candidates.sort((a, b) => Math.abs(a.x - rect.x) - Math.abs(b.x - rect.x))[0];
}

function sameRow(rect: PdfSigningRect, box: PdfSigningRect) {
  return box.y < bottom(rect) && bottom(box) > rect.y;
}

type Placement = {
  rect: PdfSigningRect; kind: PdfSigningKind; page: PdfPageLayout; anchor?: PdfSigningRect;
  rightEdge?: number; onBlank?: boolean; occupied?: readonly PdfSigningRect[];
};

function printedObstacles(page: PdfPageLayout, gap: number, occupied: readonly PdfSigningRect[]) {
  return (page.placementText ?? page.text).filter(({ width, height }) => width > 0 && height > 0).map((box) => ({
    x: box.x - gap, y: box.y - gap / 2, width: box.width + gap * 2, height: box.height + gap,
  })).concat(occupied).sort((a, b) => a.x - b.x);
}

function nearbyLabel({ rect, kind, anchor, onBlank }: Placement, hits: PdfSigningRect[], boxes: PdfSigningRect[], gap: number) {
  if (anchor || hits.length) return anchor ?? hits[0];
  if (kind !== 'signature' || onBlank) return;
  // Direct coordinates have no explicit label. Look just to the left for a
  // related text run so a short signature is sized even if it misses the label.
  return boxes.findLast((box) => sameRow(rect, box) && rect.x - right(box) >= 0 && rect.x - right(box) < gap * 6);
}

function ruledBand(page: PdfPageLayout, label: PdfSigningRect) {
  const lines = page.lines.filter((line) => line.source === 'rule' && line.x <= label.x + label.width / 2
    && line.x + line.width >= right(label));
  const center = label.y + label.height / 2;
  const top = lines.findLast(({ y }) => y <= center)?.y;
  const end = lines.find(({ y }) => y > center)?.y;
  if (top === undefined || end === undefined) return;
  const height = end - top;
  const points = height * (page.height ?? 792);
  // Treat two nearby rules as the row's border, not widely spaced page separators.
  if (points >= 12 && points <= 60) return { top, end, height };
}

function signatureRow(rect: PdfSigningRect, page: PdfPageLayout, label: PdfSigningRect) {
  const band = ruledBand(page, label);
  if (!band) return;
  const height = Math.min(band.height, Math.max(band.height * 0.94, rect.height));
  const y = Math.max(band.top, Math.min(band.end - height, bottom(label) - height * 0.75));
  return { ...rect, y, height };
}

function inferredRow({ rect, kind, onBlank, page }: Placement, label?: PdfSigningRect) {
  // Without graphic borders, infer room from the label height and keep enough
  // vertical space for the font metrics and the mark's insets.
  const minimumMarkHeight = kind === 'signature' && (label || onBlank)
    ? Math.max(28 / (page.height ?? 792), (label?.height ?? 0) * 1.8) : 0;
  const height = Math.max(rect.height, Math.min(1, minimumMarkHeight));
  const y = clamp(onBlank ? bottom(rect) - height :
    label ? bottom(label) - height * 0.75 : rect.y, 1 - height);
  return { ...rect, y, height };
}

function signingRow(placement: Placement, label?: PdfSigningRect) {
  const { rect, kind, onBlank, page } = placement;
  const ruled = kind === 'signature' && label && !onBlank && signatureRow(rect, page, label);
  return ruled || inferredRow(placement, label);
}

function isClear({ rect, anchor }: Placement, row: PdfSigningRect, rightEdge: number, hits: PdfSigningRect[]) {
  const unchanged = row.height === rect.height && Math.abs(row.y - rect.y) < 1e-9;
  return !hits.length && unchanged && rect.y >= 0 && bottom(rect) <= 1 && right(rect) <= rightEdge && (!anchor || rect.x >= right(anchor));
}

type LabelPlacement = { label: PdfSigningRect; row: PdfSigningRect; boxes: PdfSigningRect[]; gap: number; rightEdge: number; minWidth: number };

function belowLabel({ label, row, boxes, gap, rightEdge, minWidth }: LabelPlacement) {
  // Walk only the band directly below the label. A field must not jump into
  // a different part of the form because its own row has no writing space.
  const below = bottom(label) + gap;
  const limit = Math.min(1 - row.height, below + row.height / 2);
  const rows = [below, ...boxes.map(bottom).filter((edge) => edge > below && edge <= limit)].sort((a, b) => a - b);
  for (const y of rows) {
    if (y > limit) break;
    const free = onRow({ rect: { ...row, y, x: label.x }, boxes, min: Math.max(0, label.x), max: rightEdge, minWidth });
    if (free) return free;
  }
}

function besideOrBelow(options: LabelPlacement) {
  const { label, row, boxes, gap, rightEdge, minWidth } = options;
  const min = right(label) + gap;
  return onRow({ rect: { ...row, x: Math.max(row.x, min) }, boxes, min, max: rightEdge, minWidth }) ?? belowLabel(options);
}

/** Keep a field clear of printed text, preferring the adjacent writing space on the same row. */
export function avoidPrintedText(placement: Placement): PdfSigningRect | undefined {
  const { rect, kind, page, rightEdge = 1, onBlank, occupied = [] } = placement;
  const gap = 2 / (page.height ?? 792);
  const boxes = printedObstacles(page, gap, occupied);
  const hits = boxes.filter((box) => intersects(rect, box));
  const label = nearbyLabel(placement, hits, boxes, gap);
  const row = signingRow(placement, label);
  if (isClear(placement, row, rightEdge, hits)) return rect;
  const minWidth = Math.min(rect.width, kind === 'signature' ? 0.14 : kind === 'date' ? 0.08 : 0.04);
  if (onBlank) {
    // A named blank must stay on its own line, not move into another answer.
    return onRow({ rect: row, boxes, min: rect.x, max: right(rect), minWidth });
  }
  if (!label) return onRow({ rect: row, boxes, min: 0, max: rightEdge, minWidth });
  return besideOrBelow({ label, row, boxes, gap, rightEdge, minWidth });
}
