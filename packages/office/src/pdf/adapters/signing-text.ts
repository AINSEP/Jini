import type { PDFPageProxy } from 'pdfjs-dist';
import type { PdfLayoutLine, PdfLayoutText, PdfPageLayout } from '../form-types.js';
import { avoidPrintedText } from '../signing-placement.js';
import type { PdfSigningSuggestion } from '../signing.js';
import { readPageLayout, type PdfPathOperators } from './page-layout.js';

const signatureLabel = /(?:^|\s)(?:signature(?:\s+of(?:\s+[^:_]+)?|\s+\([^)]{1,32}\))?|sign\s+here|x(?=\s*_{3,}))\s*:?\s*(?:_{3,})?\s*$/iu;
const dateLabel = /^(?:date(?:\s+signed)?|signing\s+date)\s*:?\s*(?:_{3,})?\s*$/iu;

const baseline = (run: PdfLayoutText) => run.y + run.height;
const sameRow = (a: PdfLayoutText, b: PdfLayoutText) => Math.abs(baseline(a) - baseline(b)) < Math.max(a.height, b.height) * 0.75;

function guideFor(run: PdfLayoutText, lines: readonly PdfLayoutLine[]) {
  return lines.find((line) => line.source === 'underscore' && line.near === run.text.slice(0, 80) &&
    line.x >= run.x && line.x < run.x + run.width && Math.abs(line.y - baseline(run)) < 0.0002);
}

function suggest({ run, kind, page, rightEdge, occupied }: { run: PdfLayoutText; kind: PdfSigningSuggestion['kind']; page: PdfPageLayout;
  rightEdge: number; occupied: PdfSigningSuggestion[];
}): PdfSigningSuggestion | undefined {
  const label = run.text.replace(/\s*_{3,}\s*$/u, '').replace(/\s*:\s*$/u, '');
  const guide = guideFor(run, page.lines);
  const gap = 2 / (page.height ?? 792);
  const height = Math.min(1, Math.max(run.height * 1.3, 0.012));
  const anchor = guide ? { ...run, width: guide.x - run.x } : run;
  const x = anchor.x + anchor.width + gap;
  const preferred = { x, y: baseline(run) - height * 0.75, width: kind === 'signature' ? 0.24 : 0.15, height };
  const onGuide = guide && avoidPrintedText({ rect: { ...preferred, x: guide.x, width: guide.width, y: guide.y - height },
    kind, page, occupied, onBlank: true });
  const rect = onGuide || avoidPrintedText({ rect: preferred, kind, page, anchor, rightEdge, occupied });
  if (rect && rect.width >= 0.01 && rect.height >= 0.01) return { ...rect, page: page.page, source: 'text', kind, label: label.slice(0, 120) };
}

export async function detectPageSignatures({ page, limit, ops }: { page: PDFPageProxy; limit: number; ops?: PdfPathOperators | undefined }) {
  const layout = await readPageLayout({ page, ops, forSigning: true });
  const sigRuns = layout.text.filter((run) => signatureLabel.test(run.text) && run.height > 0 && run.width > 0);
  const signatures = sigRuns.filter((run) => !/^sign\s+here\s*:?$/iu.test(run.text)
    || !sigRuns.some((other) => other !== run && /^signature\b/iu.test(other.text) && sameRow(run, other)));
  const dates = layout.text.filter((run) => dateLabel.test(run.text) && run.height > 0 && run.width > 0
    && (/signed|signing/iu.test(run.text) || signatures.some((other) => sameRow(run, other))));
  const candidates = [...signatures.map((run) => ({ run, kind: 'signature' as const })), ...dates.map((run) => ({ run, kind: 'date' as const }))]
    .sort((a, b) => a.run.x - b.run.x);
  const found: PdfSigningSuggestion[] = [];
  for (const { run, kind } of candidates) {
    const next = candidates.find((candidate) => candidate.run.x > run.x && sameRow(run, candidate.run));
    const field = suggest({ run, kind, page: layout, rightEdge: next?.run.x ?? 1, occupied: found });
    if (field) found.push(field);
    if (found.length >= limit) break;
  }
  return found;
}
