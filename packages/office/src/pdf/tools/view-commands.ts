import { pdfLinePageSize } from '../layout-limits.js';
import { blankId } from '../signing/signing-blanks.js';
import { CommandRefusal } from './command.js';
import type { PdfField, PdfLayoutText, PdfPageLayout, PdfSigningRect } from '../index.js';
import { z } from 'zod';
import { selectedPdfSigner } from '../workspace.js';
import { initialPdfView, pdfViewerTabs, viewerSheetSizing, type PdfFindMatch, type PdfFindResult, type PdfViewState } from '../workspace.js';
import { jsonOutput, command } from './command.js';
import type { CommandCaller } from './command.js';
import { pdfFileInput } from './schemas.js';
import type { PdfSigningCommands, PdfViews } from './command-ports.js';
import type { PdfPageReader } from '../core/pdf-page-reader.js';
import type { OcrWord } from '../core/pdf-page-reader.js';
import { registerSigningQuestions } from './signing-questions.js';

const page = z.number().int().positive();
const findInput = pdfFileInput.extend({
  query: z.string().trim().max(240).optional(),
  pages: z.array(page).min(1).max(1000).optional().describe('One-based page numbers. Omit to search the document.'),
  includeOcr: z.boolean().optional().describe('Read image-only pages with local OCR. Defaults to true for a non-empty query and false otherwise.'),
  limit: z.number().int().min(1).max(1000).optional().describe('Maximum findings returned. Counts and pages include findings beyond this limit.'),
  lineOffset: z.number().int().nonnegative().optional().describe('Zero-based blank-line offset. Specify one page and omit limit.'),
  includeSummary: z.boolean().optional().describe('Return total findings, matching pages and whether the search had selectable text.'),
  includeLines: z.boolean().optional().describe('Include underscore blanks, horizontal rules and printed checkboxes. Defaults to true.'),
}).refine(({ lineOffset, pages, limit, includeLines }) => lineOffset === undefined || (pages?.length === 1 && limit === undefined && includeLines !== false),
  { path: ['lineOffset'], message: 'Specify one page and include lines without a result limit when using lineOffset.' });
const viewInput = pdfFileInput.extend({
  page: page.optional().describe('Scroll to this one-based page in the continuous viewer.'),
  zoom: z.number().int().min(50).max(250).optional().describe('Zoom percentage relative to fit-to-width.'),
  panel: z.enum(pdfViewerTabs).optional().describe('Switch the single bottom sheet to this tab and expand it unless panelOpen is false.'),
  panelOpen: z.boolean().optional().describe('Expand (true) or collapse (false) the single Viewer bottom sheet.'),
  sheetHeight: z.number().int().min(viewerSheetSizing.min).max(viewerSheetSizing.max).optional().describe('Remember the expanded sheet height as a percentage of the Viewer.'),
  guided: z.boolean().optional().describe('Enter or exit guided signing without applying any values.'),
  findOpen: z.boolean().optional(),
  includeCertificate: z.boolean().optional().describe('Set whether the Sign tab includes a certificate page when finishing.'),
  focusedFieldId: z.uuid().nullable().optional().describe('Go to and focus a signing field by ID, or clear focus with null.'),
  focusedFormField: z.strictObject({ name: z.string().min(1), widget: z.number().int().nonnegative() }).nullable().optional()
    .describe('Scroll to and highlight an AcroForm widget, by exact field name and zero-based index in the widgets array from pdf.inspect or pdf.signing_state.'),
});

const normalize = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').toLowerCase();

function surroundingBounds(runs: PdfSigningRect[]): PdfSigningRect {
  const x = Math.min(...runs.map((run) => run.x));
  const y = Math.min(...runs.map((run) => run.y));
  return { x, y, width: Math.max(...runs.map((run) => run.x + run.width)) - x,
    height: Math.max(...runs.map((run) => run.y + run.height)) - y };
}

type Run = PdfLayoutText & { confidence?: number };

function indexRuns(runs: readonly Run[]) {
  let text = '';
  const positions = runs.map((run) => {
    const start = text.length + 1;
    text += ' ' + normalize(run.text);
    return { start, end: text.length, run };
  });
  return { positions, text };
}

function meanConfidence(runs: readonly Run[]) {
  const values = runs.flatMap(({ confidence }) => confidence === undefined ? [] : [confidence]);
  return values.length ? { confidence: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 100) / 100 } : {};
}

function matchingRuns(runs: readonly Run[], query: string) {
  if (!query) return runs.map(({ text, confidence: _confidence, ...bounds }) => ({ text, bounds }));
  const { text, positions } = indexRuns(runs);
  const matches = [];
  let cursor = 0;
  for (let start = text.indexOf(query); start >= 0; start = text.indexOf(query, start + query.length)) {
    while (positions[cursor]!.end <= start) cursor++;
    const selected = [];
    for (let index = cursor; positions[index] && positions[index]!.start < start + query.length; index++) selected.push(positions[index]!.run);
    matches.push({ text: selected.map((run) => run.text).join(' '), bounds: surroundingBounds(selected), ...meanConfidence(selected) });
  }
  return matches;
}

const ocrRuns = (words: readonly OcrWord[]): Run[] => words.map(({ text, left, top, right, bottom, confidence }) =>
  ({ text, x: left, y: top, width: right - left, height: bottom - top, ...(confidence !== undefined && { confidence }) }));

const noBounds = { x: 0, y: 0, width: 0, height: 0 };

function skippedOcrMatch(page: number, reason: string): PdfFindMatch {
  return { page, text: '', bounds: noBounds, source: 'ocr-skipped', reason };
}

function findMatches({ id, layout, needle, includeLines }: { id: string; layout: readonly PdfPageLayout[]; needle: string; includeLines: boolean }) {
  let room = pdfLinePageSize;
  let omitted = 0;
  let skipped = 0;
  const omittedPages = new Set<number>();
  const found = layout.flatMap(({ page, text, lines, omittedLines = 0, skippedLines = 0 }): PdfFindMatch[] => {
    const kept = includeLines ? lines.slice(0, room) : [];
    room -= kept.length;
    const left = includeLines ? lines.length - kept.length + omittedLines : 0;
    omitted += left;
    skipped += skippedLines;
    // A page can still have findings after the shared form-line cap is exhausted.
    if (left || skippedLines) omittedPages.add(page);
    return [
      ...matchingRuns(text, needle).map((match) => ({ page, ...match, source: 'text' as const })),
      ...kept.map((line) => ({
        page, text: line.blank ?? '', source: line.source, near: line.near, blankId: blankId(id, page, line),
        // A checkbox reports its whole box; a line has no height and its y is the line.
        bounds: { x: line.x, y: line.y - (line.height ?? 0), width: line.width, height: line.height ?? 0 },
      })),
    ];
  });
  // Preserve the form-line diagnostic even when caller limits trim actual findings.
  const nextLineOffset = layout.length === 1 && omitted ? skipped + pdfLinePageSize - room : undefined;
  if (omitted) found.push({ page: omittedPages.values().next().value!, text: '', bounds: noBounds, source: 'lines-skipped',
    reason: `${omitted} more blank lines were left out. ${linePagingHint(nextLineOffset)}` });
  return { found, omitted: omitted + skipped, omittedPages, nextLineOffset };
}

function linePagingHint(nextLineOffset?: number) {
  return nextLineOffset === undefined ? 'Search one page at a time to page through its blank lines.'
    : `Search this page again with lineOffset ${nextLineOffset} and omit limit to continue.`;
}

function findOcrRuns(words: readonly OcrWord[], query: string) {
  const runs = ocrRuns(words);
  // Extraction keeps each word's original confidence and bounds for review clients.
  if (!query) {
    return runs.map(({ text, confidence, ...bounds }) => ({
      text, bounds, ...(confidence !== undefined && { confidence }),
    }));
  }
  return matchingRuns(runs, query);
}

/** Image-only pages have no text layer, so read them with OCR and search the recognized words. */
async function ocrMatches({ reader, bytes, pages, query, signal }: {
  reader: PdfPageReader; bytes: Uint8Array; pages: number[]; query: string; signal?: AbortSignal | undefined;
}): Promise<PdfFindMatch[]> {
  const { pages: read, skipped } = await reader.ocr({ bytes, pages, signal });
  return [
    ...read.flatMap(({ page, words }) => findOcrRuns(words, query).map((match) => ({ page, ...match, source: 'ocr' as const }))),
    ...skipped.map(({ page, reason }) => skippedOcrMatch(page, reason)),
  ];
}

const agentFindTextChars = 32_000;

/** Agents get a default cut. A host limit replaces it and applies to people too. */
function clipFindText(matches: PdfFindMatch[], caller: CommandCaller, hostLimit?: number): PdfFindMatch[] {
  if (hostLimit === undefined && caller.actor === 'user') return matches;
  let remaining = hostLimit ?? agentFindTextChars;
  let cut = 0;
  const clip = (value: string) => {
    const excerpt = value.slice(0, remaining);
    remaining -= excerpt.length;
    cut += value.length - excerpt.length;
    return excerpt;
  };
  const result = matches.map(match => ({
    ...match, text: clip(match.text), ...(match.near === undefined ? {} : { near: clip(match.near) }),
  }));
  if (cut) result.push({
    page: matches.at(-1)!.page, text: '', bounds: noBounds,
    source: 'text-truncated', reason: `Text was clipped: ${cut} characters were left out. Search fewer pages at a time.`,
  });
  return result;
}

const findDiagnostics: ReadonlySet<PdfFindMatch['source']> = new Set(['lines-skipped', 'ocr-skipped', 'text-truncated']);

function findResult({ found, omitted, omittedPages, nextLineOffset }: ReturnType<typeof findMatches>, ocr: PdfFindMatch[],
  limit: number | undefined, noSelectableText: boolean, caller: CommandCaller, hostLimit?: number): PdfFindResult {
  const pages = new Set(omittedPages);
  let matchCount = omitted;
  let shown = 0;
  const matches = [...found, ...ocr].sort((a, b) => a.page - b.page).filter(match => {
    // A skipped or clipped entry is useful context, but does not count against the result limit.
    if (findDiagnostics.has(match.source)) return true;
    pages.add(match.page);
    matchCount++;
    return shown++ < (limit ?? Infinity);
  });
  return { matches: clipFindText(matches, caller, hostLimit), matchCount, pages: [...pages].sort((a, b) => a - b), noSelectableText,
    ...(nextLineOffset !== undefined && limit === undefined && { nextLineOffset }) };
}

async function searchImagePages({ id, needle, pages, includeOcr, caller, library, pageReader, requireAccess }: {
  id: string; needle: string; pages: number[]; includeOcr: boolean | undefined; caller: CommandCaller; pageReader?: PdfPageReader | undefined;
} & Pick<PdfSigningCommands, 'library' | 'requireAccess'>) {
  // Keep OCR restricted to query searches on pages with no selectable text.
  // This default keeps browsing the text layer inexpensive. Explicit extraction can omit the query.
  if (!(includeOcr ?? Boolean(needle)) || !pages.length) return [];
  if (!pageReader) {
    // Ordinary searches still return text results when the host has no OCR reader.
    return includeOcr ? pages.map(page => skippedOcrMatch(page, 'unavailable')) : [];
  }
  const file = await library.read({ id });
  if (!file) return [];
  const ocr = await ocrMatches({ reader: pageReader, bytes: file.bytes, pages, query: needle, signal: caller.signal });
  await requireAccess(id, caller);
  return ocr;
}

function registerFind({ registry, signing, library, requireAccess, pageReader, maxFindTextChars }: PdfSigningCommands & { pageReader?: PdfPageReader; maxFindTextChars?: number | undefined }) {
  if (maxFindTextChars !== undefined && !(Number.isSafeInteger(maxFindTextChars) && maxFindTextChars > 0)) {
    throw new Error('maxFindTextChars must be a positive whole number. Omit it to keep the default.');
  }
  registry.register(command({ output: jsonOutput,
    id: 'pdf.find_text', input: findInput, risk: 'read',
    description: 'Search a PDF for text runs, underscore blanks, horizontal rules, printed checkboxes, and (on scans) OCR matches.\nUse when: locating text on pages, finding blankId lines and checkboxes for pdf.add_field/pdf.fill_fields/pdf.fill_and_sign, or searching scanned pages with local OCR.\nDon\'t use when: detecting unlabeled signature rows without ruled lines — use pdf.detect_sign_fields instead; or viewing a page visually as an image — use pdf.page_image instead.\nArguments: id (PDF ID), optional query (case-insensitive search text up to 240 chars; omit for all text), optional pages (1-based page numbers, 1-1000), optional includeOcr (boolean, defaults to true for a non-empty query and false otherwise; set true to extract words and bounds without a query), optional limit (1–1000 findings to return), optional lineOffset (zero-based blank-line offset; use nextLineOffset with one selected page and omit limit), optional includeSummary (boolean), and optional includeLines (boolean, defaults true; lines and checkboxes return regardless of query). Bounds are normalized top-left fractions. A blankId with source "checkbox" takes only kind checkbox (value true to tick it), and near is the text beside the box.\nReturns: An array of findings by default. Set includeSummary to true or provide limit or lineOffset to return { matches, matchCount, pages, noSelectableText, nextLineOffset? }. matchCount and the sorted one-based pages include findings beyond the requested limit. noSelectableText is true if the searched pages lack selectable text, even when OCR finds matches. The matches array is sorted by page with text, bounds, source ("text" | line source | "ocr" | "ocr-skipped" | "lines-skipped"), optional near, blankId, confidence (0-1), and reason. The page reader\'s own limits decide how many pages OCR reads; each skipped page comes back as ocr-skipped with a reason (limit, timeout, failed, or unavailable for an explicit OCR request without a reader). Text and nearby text share a 32,000 character agent limit unless the host sets another. A text-truncated entry reports clipping. Each response lists up to 200 blank lines and checkboxes. A lines-skipped entry explains how to continue. On a single page search without limit, nextLineOffset is present when more lines remain.\nSide effects: None; read-only.\nFails when: PDF access is denied or input fails validation (INPUT), or the command is unavailable (UNAVAILABLE).\nKeywords: search PDF, find text in PDF, locate blank lines.\nExamples: "Find where Total Due appears in this PDF"; "Locate all signature blanks on page 3."',
    apply: async ({ id, query, pages, includeLines, includeOcr, limit, includeSummary, lineOffset }, caller) => {
      await requireAccess(id, caller);
      const layout = await signing.layout({ id, pages, includeRules: includeLines, lineOffset });
      await requireAccess(id, caller);
      const needle = normalize(query ?? '');
      const findings = findMatches({ id, layout, needle, includeLines: includeLines !== false });
      const blankPages = layout.filter(({ text }) => !text.some(run => run.text.trim())).map(({ page }) => page);
      const ocr = await searchImagePages({ id, needle, pages: blankPages, includeOcr, caller, library, pageReader, requireAccess });
      const result = findResult(findings, ocr, limit, blankPages.length === layout.length, caller, maxFindTextChars);
      return includeSummary || limit !== undefined || lineOffset !== undefined ? result : result.matches;
    },
  }));
}

type SheetHeight = { read(): number | undefined; write(height: number): void };
const sheetHeight = viewInput.shape.sheetHeight;

export function createViews(changed: () => void, preference?: SheetHeight): PdfViews {
  const views = new Map<string, Omit<PdfViewState, 'sheetHeight'>>();
  let height = sheetHeight.safeParse(preference?.read()).data ?? initialPdfView.sheetHeight;
  const read = (id: string): PdfViewState => ({ ...(views.get(id) ?? initialPdfView), sheetHeight: height });
  const update = (id: string, changes: Partial<PdfViewState>) => {
    const { sheetHeight: next, ...view } = { ...read(id), ...changes };
    if (next !== height) { preference?.write(next); height = next; }
    if (!views.has(id) && views.size >= 64) {
      const unused = [...views].find(([, state]) => !state.signatureRequest);
      if (unused) views.delete(unused[0]);
    }
    views.set(id, view);
    changed();
    return { ...view, sheetHeight: height };
  };
  return { read, update };
}

type ViewPorts = PdfSigningCommands & {
  pageReader?: PdfPageReader; maxFindTextChars?: number | undefined; signaturePromptTimeoutMs?: number | undefined;
  show: (caller: CommandCaller, page: string) => void; changed: () => void; sheetHeight?: SheetHeight;
};
type ViewChanges = Omit<z.output<typeof viewInput>, 'id'>;

function formFieldPage(fields: readonly PdfField[], { name, widget }: NonNullable<ViewChanges['focusedFormField']>) {
  const target = fields.find((field) => field.name === name)?.widgets?.[widget];
  if (!target) throw new CommandRefusal('INPUT', 'The PDF form field is unavailable.');
  return target.page;
}

async function signingFieldPage(signing: ViewPorts['signing'], id: string, fieldId: string) {
  const field = (await signing.state({ id })).draft.fields.find((field) => field.id === fieldId);
  if (!field) throw new CommandRefusal('INPUT', 'The signing field was removed.');
  return field.page;
}

function validatePage(page: number, count: number | null) {
  if (count && page > count) throw new CommandRefusal('INPUT', 'The PDF page is unavailable.');
}

function viewPatch(changes: ViewChanges, current: PdfViewState): Partial<PdfViewState> {
  const explicit = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  return { ...(changes.panel && changes.panelOpen === undefined && { panelOpen: true }),
    ...(changes.page !== undefined && { pageNavigation: current.pageNavigation + 1 }),
    ...(changes.page !== undefined && changes.focusedFieldId === undefined && { focusedFieldId: null }),
    ...(changes.page !== undefined && changes.focusedFormField === undefined && { focusedFormField: null }), ...explicit };
}

function registerViewState(ports: ViewPorts, { read, update }: PdfViews) {
  const { registry, signing, requireAccess, show } = ports;
  registry.register(command({ output: jsonOutput,
    id: 'pdf.view_state', input: pdfFileInput, risk: 'read',
    description: 'Read the PDF viewer’s current page, zoom, bottom sheet state, focused field, and signing preferences.\nUse when: checking what page, zoom level, bottom-sheet tab, or field is currently shown before calling pdf.set_view.\nDon\'t use when: changing the viewer state — use pdf.set_view instead; or inspecting signing field values and completion — use pdf.signing_state instead.\nArguments: id (PDF Library ID).\nReturns: PdfViewState object (page, pageNavigation, zoom, panel, panelOpen, sheetHeight, guided, findOpen, includeCertificate, focusedFieldId, focusedFormField).\nSide effects: None; read-only.\nFails when: PDF access is denied or id is invalid (INPUT), or the command is unavailable (UNAVAILABLE).\nKeywords: PDF viewer state, current PDF page, check zoom.\nExamples: "What page of the PDF am I currently viewing?"; "Is the Sign bottom sheet open right now?"',
    apply: async ({ id }, caller) => { await requireAccess(id, caller); return read(id); },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.set_view', input: viewInput, risk: 'local-reversible',
    description: 'Control the PDF viewer’s page, zoom, bottom sheet, field focus, Find bar, guided mode, and certificate toggle.\nUse when: scrolling to a page, adjusting zoom, opening/closing/resizing the bottom sheet or switching its tab, highlighting a signing or AcroForm field, or toggling Find/certificate preference.\nDon\'t use when: only reading the current viewer state — use pdf.view_state instead; starting manual guided signing on the sign route — use pdf.start_signing instead; or editing PDF pages — use pdf.rotate_pages or pdf.reorder_pages instead.\nArguments: id (PDF ID) plus any subset of page (1-based), zoom (50-250%), panel (tab ID; expands sheet unless panelOpen is false), panelOpen, sheetHeight, guided, findOpen, includeCertificate, focusedFieldId (UUID or null), and focusedFormField ({name, widget} or null).\nReturns: Updated PdfViewState object.\nSide effects: Updates viewer state and remembers sheetHeight preference; navigates back to pdfs/<id> when exiting guided mode; does not modify PDF content or apply field values.\nFails when: PDF access is denied, page is out of range, or focused signing/form field is unavailable (INPUT); or undo is running (BUSY).\nKeywords: scroll PDF, zoom PDF, focus field.\nExamples: "Scroll the PDF to page 4 and zoom to 150%"; "Highlight the signature box in the viewer."',
    apply: async ({ id, ...changes }, caller) => {
      await requireAccess(id, caller);
      if (changes.focusedFormField) {
        const { fields } = await signing.inspect(id);
        await requireAccess(id, caller);
        changes.page = formFieldPage(fields, changes.focusedFormField);
        changes.focusedFieldId = null;
      } else if (changes.focusedFieldId) {
        changes.page = await signingFieldPage(signing, id, changes.focusedFieldId);
        changes.focusedFormField = null;
      }
      if (changes.page !== undefined) {
        const count = await signing.pageCount(id);
        await requireAccess(id, caller);
        validatePage(changes.page, count);
      }
      const current = read(id);
      const leaving = changes.guided === false && current.guided;
      const view = update(id, viewPatch(changes, current));
      if (leaving) show(caller, `pdfs/${id}`);
      return view;
    },
  }));
}

function registerViewNavigation({ registry, signing, requireAccess, show }: ViewPorts, { read, update }: PdfViews) {
  registry.register(command({ output: jsonOutput,
    id: 'pdf.observe_page', input: pdfFileInput.extend({ page, pageNavigation: z.number().int().nonnegative() }), risk: 'read', uiOnly: true,
    description: 'Synchronize the PDF viewer state with the currently visible page during manual scrolling.\nUse when: the renderer reports a manual scroll position change to keep view state aligned.\nDon\'t use when: programmatically scrolling or changing viewer controls — use pdf.set_view instead; or reading the current page — use pdf.view_state instead.\nArguments: id (PDF ID), page (1-based visible page), and pageNavigation (non-negative sequence counter from current view state).\nReturns: Current or updated PdfViewState object.\nSide effects: Updates tracked visible page and clears focused field if pageNavigation matches; does not change document revisions; UI-only.\nFails when: Called by an agent (HUMAN_REQUIRED) or PDF access/input fails validation (INPUT).\nKeywords: sync scroll page, track PDF scroll, viewer page update.\nExamples: "Sync the viewer to the page the user scrolled to"; "Record the visible PDF page."',
    apply: async ({ id, page, pageNavigation }, caller) => {
      await requireAccess(id, caller);
      const count = await signing.pageCount(id);
      await requireAccess(id, caller);
      const current = read(id);
      if (current.pageNavigation !== pageNavigation || current.page === page || (count && page > count)) return current;
      return update(id, { page, focusedFieldId: null, focusedFormField: null });
    },
  }));
  registry.register(command({ output: jsonOutput,
    id: 'pdf.start_signing', input: pdfFileInput, risk: 'local-reversible',
    description: 'Open the PDF signing view in manual guided signing mode for the user to sign themselves.\nUse when: the user asks to sign the PDF by hand in the signing interface.\nDon\'t use when: filling or signing on the user’s behalf — use pdf.signing_state with pdf.fill_fields or pdf.fill_and_sign instead; or adjusting general viewer controls — use pdf.set_view instead.\nArguments: id (PDF Library ID).\nReturns: Updated PdfViewState object with panel "sign", panelOpen true, and guided set to true if unfilled fields exist for the selected signer.\nSide effects: Opens the Sign tab, navigates to pdfs/<id>/sign, and enters guided mode when unfilled fields exist; does not apply signatures or modify the PDF.\nFails when: PDF access is denied or id is invalid (INPUT), or undo is running (BUSY).\nKeywords: start signing, sign PDF myself, open signing mode.\nExamples: "Open this PDF so I can sign it myself"; "Launch guided signing on this contract."',
    apply: async ({ id }, caller) => {
      await requireAccess(id, caller);
      const { draft } = await signing.state({ id });
      await requireAccess(id, caller);
      const signer = selectedPdfSigner(draft);
      const guided = !draft.signedCopy && draft.fields.some((field) => !field.value && field.signer === signer);
      const view = update(id, { panel: 'sign', panelOpen: true, guided, focusedFieldId: null });
      show(caller, `pdfs/${id}/sign`);
      return view;
    },
  }));
}

export function registerPdfViewCommands(ports: ViewPorts) {
  const views = createViews(ports.changed, ports.sheetHeight);
  registerFind(ports);
  registerSigningQuestions({ ...ports, views });
  registerViewState(ports, views);
  registerViewNavigation(ports, views);
}
