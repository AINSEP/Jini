import { avoidPrintedText } from './pdf-signing-placement.js';
import type { readPdfViewerLayout, PdfViewerBounds } from './pdf-viewer.js';

type Layout = Awaited<ReturnType<typeof readPdfViewerLayout>>;
type Run = Layout['text'][number];

export interface PdfSigningSuggestion extends PdfViewerBounds {
  readonly source: 'widget' | 'text';
  readonly kind: 'signature' | 'date';
  readonly page: number;
  readonly label: string;
}

const signatureLabel = /(?:^|\s)(?:signature(?:\s+of(?:\s+[^:_]+)?|\s+\([^)]{1,32}\))?|sign\s+here|x(?=\s*_{3,}))\s*:?\s*(?:_{3,})?\s*$/iu;
const dateLabel = /^(?:date(?:\s+signed)?|signing\s+date)\s*:?\s*(?:_{3,})?\s*$/iu;
const baseline = (run: Run) => run.y + run.height;
const sameRow = (left: Run, right: Run) =>
  Math.abs(baseline(left) - baseline(right)) < Math.max(left.height, right.height) * 0.75;

function guideFor(run: Run, page: Layout) {
  return page.lines.find(line => line.source === 'underscore' && line.near === run.text.slice(0, 80)
    && line.x >= run.x && line.x < run.x + run.width && Math.abs(line.y - baseline(run)) < 0.0002);
}

function visibleRun(run: Run) {
  return run.height > 0 && run.width > 0;
}

function signingLabels(page: Layout) {
  const candidates = page.text.filter(run => visibleRun(run) && signatureLabel.test(run.text));
  // “Sign here” on the same row commonly labels an existing signature field twice.
  const signatures = candidates.filter(run => !/^sign\s+here\s*:?$/iu.test(run.text)
    || !candidates.some(other => other !== run && /^signature\b/iu.test(other.text) && sameRow(run, other)));
  const dates = page.text.filter(run => visibleRun(run) && dateLabel.test(run.text)
    && (/signed|signing/iu.test(run.text) || signatures.some(other => sameRow(run, other))));
  return [...signatures.map(run => ({ run, kind: 'signature' as const })),
    ...dates.map(run => ({ run, kind: 'date' as const }))].sort((a, b) => a.run.x - b.run.x);
}

function suggest(run: Run, kind: PdfSigningSuggestion['kind'], page: Layout, rightEdge: number, occupied: PdfSigningSuggestion[]) {
  const guide = guideFor(run, page);
  const gap = 2 / page.height;
  const height = Math.min(1, Math.max(run.height * 1.3, 0.012));
  const anchor = guide ? { ...run, width: guide.x - run.x } : run;
  const rect = { x: anchor.x + anchor.width + gap, y: baseline(run) - height * 0.75, width: kind === 'signature' ? 0.24 : 0.15, height };
  const guided = guide && avoidPrintedText({ rect: { ...rect, x: guide.x, width: guide.width, y: guide.y - height },
    kind, page, occupied, onBlank: true });
  const placed = guided || avoidPrintedText({ rect, kind, page, anchor, rightEdge, occupied });
  if (!placed || placed.width < 0.01 || placed.height < 0.01) return;
  const label = run.text.replace(/\s*_{3,}\s*$/u, '').replace(/\s*:\s*$/u, '').slice(0, 120);
  return { ...placed, page: page.page, kind, label, source: 'text' as const };
}

/** Infer signing fields from printed labels and rule geometry in viewer coordinates. */
export function findPdfSignatureLines(page: Layout, limit = 200): readonly PdfSigningSuggestion[] {
  const labels = signingLabels(page);
  const suggestions: PdfSigningSuggestion[] = [];
  for (const { run, kind } of labels) {
    if (suggestions.length >= limit) break;
    const next = labels.find(candidate => candidate.run.x > run.x && sameRow(run, candidate.run));
    const field = suggest(run, kind, page, next?.run.x ?? 1, suggestions);
    if (field) suggestions.push(field);
  }
  return suggestions;
}
