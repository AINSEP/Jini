import { isAbortError } from '@jini-ai/core/text';
import type { Invocation } from '../command-dispatch.js';
import type { CanvasContrastSample, CanvasHotspot, CanvasLintCoverage, CanvasLintFinding, CanvasScreenLint, CanvasToken } from '../contracts.js';
import { maxAuditViolations, maxContrastSamples, type CanvasHtmlPort, type CanvasSourceNode } from '../ports.js';
import { assertRevision, readBoard } from './export.js';
import { decodeStyleAttribute, readInlineStyle } from './inline-style.js';
import { CanvasInputError, diagnosticLabel, id, rejectInput } from './input.js';
import { screenById } from './screen.js';
import { tokenReadback } from './token.js';

const maxFindings = 500;
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const inertTags: ReadonlySet<string> = new Set(['template', 'script', 'style', 'noscript', 'head', 'title']);
const controls: ReadonlySet<string> = new Set(['input', 'select', 'textarea', 'button', 'meter', 'output', 'progress']);
const nameRoles: ReadonlySet<string> = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'textbox', 'combobox', 'slider']);

type Finding = Omit<CanvasLintFinding, 'screenId'>;
type Report = (finding: Finding) => void;
type Attributes = ReadonlyMap<string, string>;

interface Element {
  readonly start: number;
  readonly handle?: string | undefined;
  readonly unsafe: boolean;
  readonly style: string;
  readonly missing?: 'alt' | 'name' | undefined;
  readonly tag?: string;
}

interface Source {
  readonly elements: readonly Element[];
  readonly coverage: CanvasLintCoverage['source'];
}

function hidden(node: CanvasSourceNode, attrs: Attributes): boolean {
  // Source lint can prove only authored hiding. External CSS and computed visibility need a browser.
  if (inertTags.has(node.tag) || attrs.has('hidden') || attrs.has('inert')) return true;
  if (attrs.get('aria-hidden')?.toLowerCase() === 'true') return true;
  if (node.tag === 'input' && attrs.get('type')?.toLowerCase() === 'hidden') return true;
  const declarations = readInlineStyle(attrs.get('style') ?? '');
  return ['display', 'visibility'].some(property => {
    const rows = declarations.filter(row => row.property === property);
    const value = (rows.findLast(row => row.important) ?? rows.at(-1))?.value.toLowerCase();
    return property === 'display' ? value === 'none' : value === 'hidden' || value === 'collapse';
  });
}

interface NameNode {
  readonly node: CanvasSourceNode;
  readonly attrs: Attributes;
  readonly hidden: boolean;
  readonly label: number | undefined;
  visibleText: boolean;
  anyText: boolean;
}

function nameNode(node: CanvasSourceNode, parent?: NameNode): NameNode {
  const attrs = new Map(node.attributes.filter(attr => !attr.namespace).map(({ name, value }) => [name, value]));
  const isHidden = Boolean(parent?.hidden) || hidden(node, attrs);
  const anyText = !inertTags.has(node.tag) && Boolean(node.directText.trim() || attrs.get('alt')?.trim());
  const label = parent?.node.tag === 'label' ? node.parent! : parent?.label;
  return { node, attrs, hidden: isHidden, label, visibleText: !isHidden && anyText, anyText };
}

function nameNodes(nodes: readonly CanvasSourceNode[]): NameNode[] {
  const rows: NameNode[] = [];
  for (const node of nodes) rows.push(nameNode(node, rows[node.parent ?? -1]));
  for (const row of rows.slice().reverse()) {
    const parent = rows[row.node.parent ?? -1];
    // A parent can take its name from visible descendants, excluding hidden subtrees.
    if (parent && !inertTags.has(parent.node.tag)) {
      // Selected options and authored control values cannot name a surrounding label.
      parent.visibleText ||= row.visibleText && !controls.has(row.node.tag);
      parent.anyText ||= row.anyText;
    }
  }
  return rows;
}

function nameIndexes(rows: readonly NameNode[]) {
  const ids = new Map<string, NameNode | null>();
  const labels = new Set<string>();
  for (const row of rows) {
    const id = row.attrs.get('id');
    const target = row.attrs.get('for');
    // Ambiguous IDs cannot establish a valid label association.
    if (id) ids.set(id, ids.has(id) ? null : row);
    if (row.node.tag === 'label' && row.visibleText && target) labels.add(target);
  }
  return { ids, labels };
}

function referencedName(value: string, ids: ReturnType<typeof nameIndexes>['ids']): boolean {
  return value.trim().split(/[\t\n\f\r ]+/u).some(id => {
    const ref = ids.get(id);
    // Explicitly referenced hidden labels can still provide an accessible name.
    return ref && (ref.anyText || Boolean(ref.attrs.get('aria-label')?.trim()));
  });
}

function needsName({ node, attrs }: NameNode): boolean {
  return controls.has(node.tag) || (node.tag === 'a' && attrs.has('href')) || nameRoles.has(attrs.get('role') ?? '');
}

function hasHtmlLabel(row: NameNode, rows: readonly NameNode[], { ids, labels }: ReturnType<typeof nameIndexes>): boolean {
  // Native labels apply only to labelable controls. A role alone does not establish an association.
  if (!controls.has(row.node.tag)) return false;
  const identifier = row.attrs.get('id');
  if (identifier && ids.get(identifier) === row && labels.has(identifier)) return true;
  const wrapper = rows[row.label ?? -1];
  return Boolean(wrapper?.visibleText && !wrapper.attrs.has('for'));
}

function hasName(row: NameNode, rows: readonly NameNode[], indexes: ReturnType<typeof nameIndexes>): boolean {
  const { attrs, node } = row;
  if (referencedName(attrs.get('aria-labelledby') ?? '', indexes.ids) || attrs.get('aria-label')?.trim()) return true;
  if (hasHtmlLabel(row, rows, indexes)) return true;
  // Text in an input or select is a value or option, not the control's label.
  return row.visibleText && !['input', 'select', 'textarea'].includes(node.tag);
}

function missingField(row: NameNode, rows: readonly NameNode[], indexes: ReturnType<typeof nameIndexes>): Element['missing'] {
  if (row.hidden || row.node.namespace !== htmlNamespace) return undefined;
  // An explicit empty alt describes a decorative image.
  if (row.node.tag === 'img' && !row.attrs.has('alt')) return 'alt';
  if (needsName(row) && !hasName(row, rows, indexes)) return 'name';
  return undefined;
}

function analyzedSource(nodes: readonly CanvasSourceNode[], problems: boolean): Source {
  const rows = nameNodes(nodes);
  const indexes = nameIndexes(rows);
  const elements = rows.map(row => ({
    start: row.node.opening?.start ?? Infinity,
    handle: row.node.handle, tag: row.node.tag,
    unsafe: !row.node.opening || row.node.recovered || row.node.raw,
    style: row.hidden ? '' : row.attrs.get('style') ?? '',
    missing: missingField(row, rows, indexes),
  }));
  return { elements, coverage: problems ? 'unsafe' : 'full' };
}

function scannedSource(html: CanvasHtmlPort, source: string): Source {
  try {
    const elements = html.elements({ html: source }).map(row => ({
      start: row.start, handle: row.handle,
      unsafe: row.start < 0 || row.start >= row.openEnd || row.openEnd > source.length,
      style: decodeStyleAttribute(row.style?.value ?? ''),
    }));
    return { elements, coverage: elements.some(row => row.unsafe) ? 'unsafe' : 'handled' };
  } catch (error) {
    // Some legacy scanners reject the whole document. Keep auditing board links and other screens.
    if (error instanceof CanvasInputError && error.code === 'canvas.document.unsafe') return { elements: [], coverage: 'unsafe' };
    throw error;
  }
}

class CanvasLintPortError extends Error {
  readonly code = 'canvas.port.failed';

  constructor(port: 'html' | 'lint', cause: unknown) {
    super(`${port} could not complete screen lint. Details: canvas.port.failed`, { cause });
  }
}

function sourceFor(html: CanvasHtmlPort, source: string, signal: Invocation['context']['signal']): Source {
  try {
    if (!html.analyze) return scannedSource(html, source);
    const { nodes, problems } = html.analyze({ html: source });
    // Implied wrappers lack a source range and do not hide authored nodes from inspection.
    return analyzedSource(nodes, problems.some(problem => problem.code !== 'canvas.source.recovered' || !!problem.range));
  } catch (error) {
    // Keep native cancellation and leave adapter details out of the tool result.
    signal.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new CanvasLintPortError('html', error);
  }
}

function handleFindings(element: Element, duplicate: boolean): Finding[] {
  if (element.handle === undefined) return [];
  const handle = diagnosticLabel(element.handle);
  const unstable = !element.handle.trim() || element.handle.length > 300 || /\p{Cc}/u.test(element.handle);
  const findings: Finding[] = [];
  if (duplicate) findings.push({ code: 'canvas.lint.duplicate-handle', severity: 'error', message: `Handle "${handle}" occurs more than once. Give each element a unique handle.` });
  if (element.unsafe) findings.push({ code: 'canvas.lint.unsafe-handle', severity: 'error', message: `Handle "${handle}" has an unsafe source range. Repair the element markup.` });
  if (unstable) findings.push({ code: 'canvas.lint.unstable-handle', severity: 'warning', message: `Handle "${handle}" must be nonblank and at most 300 characters without controls. Rename the handle.` });
  return findings.map(finding => ({ ...finding, handle: unstable ? handle : element.handle! }));
}

function markupFinding({ missing, tag }: Element, address: { handle?: string }): Finding | undefined {
  // Tag names can come from arbitrary custom markup.
  const name = diagnosticLabel(tag ?? 'element');
  if (missing === 'alt') return { ...address, code: 'canvas.lint.missing-alt', severity: 'warning', message: 'Image is missing alt. Add a description or alt="" for decoration.' };
  if (missing === 'name') return { ...address, code: 'canvas.lint.missing-name', severity: 'warning', message: `${name} is missing an accessible name. Add visible label text or a valid ARIA label.` };
  return undefined;
}

function driftFindings(style: string, tokens: readonly CanvasToken[], handle: string): Finding[] {
  if (!style || !tokens.length) return [];
  const { matches } = tokenReadback(readInlineStyle(style), tokens);
  const byProperty = new Map<string, typeof matches[number][]>();
  for (const match of matches) {
    const candidates = byProperty.get(match.property) ?? [];
    candidates.push(match);
    byProperty.set(match.property, candidates);
  }
  return [...byProperty.values()].flatMap(([match, tie]) => {
    // A tie or repeat declaration is ambiguous. Leave it for inspection without a suggested replacement.
    if (!match || tie) return [];
    const { property, value, name } = match;
    return [{ code: 'canvas.lint.token-drift', severity: 'warning', handle,
      message: `${diagnosticLabel(property)} uses ${diagnosticLabel(value)}. Consider var(${diagnosticLabel(name)}).` }];
  });
}

function elementFindings(element: Element, count: number, duplicate: boolean): Finding[] {
  const findings = handleFindings(element, duplicate);
  // Ambiguous or unsafe handles must not be used to address a suggested edit.
  const handle = count === 1 && !findings.length ? element.handle : undefined;
  const finding = markupFinding(element, handle === undefined ? {} : { handle });
  if (finding) findings.push(finding);
  return findings;
}

function brokenHotspot(hotspot: CanvasHotspot, screenIds: ReadonlySet<string>, count: number | undefined): string | undefined {
  if (!screenIds.has(hotspot.screenId)) return `source screen "${diagnosticLabel(hotspot.screenId)}" is missing`;
  if (count !== undefined && count !== 1) return `source handle "${diagnosticLabel(hotspot.handle)}" is missing or ambiguous`;
  if (hotspot.action !== 'back' && !screenIds.has(hotspot.targetId ?? '')) {
    return `target screen "${diagnosticLabel(hotspot.targetId ?? '')}" is missing`;
  }
  return undefined;
}

function hotspotFinding(hotspot: CanvasHotspot, screenIds: ReadonlySet<string>, count: number | undefined): Finding | undefined {
  const reason = brokenHotspot(hotspot, screenIds, count);
  if (!reason) return undefined;
  const hotspotId = diagnosticLabel(hotspot.id);
  return { code: 'canvas.lint.dangling-hotspot', severity: 'error', hotspotId: hotspot.id,
    message: `Hotspot "${hotspotId}" has a broken reference: ${reason}. Repair or remove the hotspot.` };
}

function groupHotspots<K extends 'screenId' | 'handle'>(hotspots: readonly CanvasHotspot[], by: K): Map<string, CanvasHotspot[]> {
  const groups = new Map<string, CanvasHotspot[]>();
  for (const hotspot of hotspots) {
    const key = hotspot[by];
    const group = groups.get(key) ?? [];
    group.push(hotspot);
    groups.set(key, group);
  }
  return groups;
}

function hotspotFindings(hotspots: readonly CanvasHotspot[], screenIds: ReadonlySet<string>, count: number | undefined): Finding[] {
  return hotspots.map(hotspot => hotspotFinding(hotspot, screenIds, count)).filter(finding => finding !== undefined);
}

function handleCounts(elements: readonly Element[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { handle } of elements) {
    if (handle !== undefined) counts.set(handle, (counts.get(handle) ?? 0) + 1);
  }
  return counts;
}

function contrastFinding(sample: CanvasContrastSample): Finding | undefined {
  const { handle, ratio } = sample;
  if (ratio === 'unknown') return { handle, code: 'canvas.lint.contrast-unknown', severity: 'warning',
    message: 'Text contrast is unknown. Check the rendered foreground and background manually.' };
  const minimum = sample.largeText ? 3 : 4.5;
  // Use the raw value for the comparison and message so a failing ratio never looks like a pass.
  if (ratio < minimum) return { handle, code: 'canvas.lint.contrast', severity: 'error',
    message: `Text contrast is ${ratio}:1. Adjust the foreground or background to reach ${minimum}:1.` };
  return undefined;
}

function invalidLint(field: string): never {
  return rejectInput('canvas.port.invalid', `lint returned invalid ${field}.`);
}

function lintRecord(value: unknown, field: string): Record<string, unknown> {
  // Treat adapter results as untrusted even when a TypeScript port supplied them.
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalidLint(field);
  return value as Record<string, unknown>;
}

function validateSample(value: unknown): CanvasContrastSample {
  const { handle, ratio, largeText } = lintRecord(value, 'contrast sample');
  if (typeof handle !== 'string') invalidLint('contrast sample handle');
  if (ratio === 'unknown' && largeText === undefined) return { handle, ratio };
  if (typeof ratio !== 'number' || !(ratio >= 1 && ratio <= 21)) invalidLint('contrast ratio (expected 1–21)');
  if (typeof largeText !== 'boolean') invalidLint('contrast sample largeText');
  return { handle, ratio, largeText };
}

function validatedContrast(value: unknown, elements: readonly Element[]) {
  const { contrast, samples } = lintRecord(value, 'contrast result');
  if (typeof contrast !== 'boolean') invalidLint('contrast coverage');
  if (!Array.isArray(samples) || samples.length > maxContrastSamples) invalidLint('contrast samples');
  // A port that did not run the check cannot report sampled results.
  if (!contrast && samples.length) invalidLint('contrast coverage');
  const counts = handleCounts(elements);
  const byHandle = new Map<string, CanvasContrastSample>();
  for (const row of samples) {
    const sample = validateSample(row);
    // Findings can only address a unique handle on the pinned screen.
    if (counts.get(sample.handle) !== 1) invalidLint('contrast sample handle');
    if (byHandle.has(sample.handle)) invalidLint('duplicate contrast sample handle');
    byHandle.set(sample.handle, sample);
  }
  return { contrast, samples: byHandle };
}

interface BrowserFindings {
  readonly contrast: boolean;
  readonly samples: ReadonlyMap<string, CanvasContrastSample>;
  readonly audit: boolean;
  readonly auditByHandle: ReadonlyMap<string, Finding[]>;
  readonly screenAudit: readonly Finding[];
}

function auditHandle(value: unknown, counts: ReadonlyMap<string, number>): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 300 || /\p{Cc}/u.test(value)) {
    invalidLint('audit violation handle');
  }
  // The pinned source must independently establish that this address is unique.
  if (counts.get(value) !== 1) invalidLint('audit violation handle');
  return value;
}

function auditFinding(value: unknown, counts: ReadonlyMap<string, number>): Finding {
  const row = lintRecord(value, 'audit violation');
  const { rule, handle } = row;
  // Accept only a bounded rule identifier and optional address. Never format peer messages or snippets.
  if (Object.keys(row).some(key => key !== 'rule' && key !== 'handle')) invalidLint('audit violation fields');
  if (typeof rule !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/u.test(rule)) invalidLint('audit violation rule');
  return {
    ...(handle === undefined ? {} : { handle: auditHandle(handle, counts) }),
    code: `canvas.lint.audit.${rule}`, severity: 'error',
    message: `Accessibility rule "${rule}" failed. Review the rule guidance and correct the affected markup.`,
  };
}

function validatedAudit(value: unknown, elements: readonly Element[]) {
  const auditByHandle = new Map<string, Finding[]>();
  const screenAudit: Finding[] = [];
  // Older ports omit audit entirely. An empty array means the audit ran and found no violations.
  if (value === undefined) return { audit: false, auditByHandle, screenAudit };
  if (!Array.isArray(value) || value.length > maxAuditViolations) invalidLint('audit violations (expected at most 500)');
  const counts = handleCounts(elements);
  for (const row of value) {
    const finding = auditFinding(row, counts);
    // Keep every row, including distinct unaddressable nodes that failed the same rule.
    if (finding.handle === undefined) {
      screenAudit.push(finding);
      continue;
    }
    const group = auditByHandle.get(finding.handle) ?? [];
    group.push(finding);
    auditByHandle.set(finding.handle, group);
  }
  return { audit: true, auditByHandle, screenAudit: screenAudit.sort((a, b) => a.code.localeCompare(b.code)) };
}

async function assertPinned({ board, dependencies, context: { signal } }: Invocation): Promise<void> {
  const current = await readBoard({ dependencies, boardId: board.id, signal });
  // The same revision on a different board does not satisfy the pin.
  if (current.id !== board.id) rejectInput('canvas.revision.stale', `Board ${diagnosticLabel(board.id)} changed. Read its revision again.`);
  assertRevision({ board: current, expected: board.revision });
}

const lintInputCodes: ReadonlySet<string> = new Set(['canvas.document.stale', 'canvas.document.timeout', 'canvas.document.unsafe', 'canvas.lint.limit']);

async function checkBrowser(invocation: Invocation, screenId: string, source: Source): Promise<BrowserFindings> {
  const { board, dependencies: { lint }, turn, context: { signal } } = invocation;
  // Unsafe markup still receives source findings without sending the document to a browser.
  if (!lint || source.coverage === 'unsafe') {
    return { contrast: false, samples: new Map(), ...validatedAudit(undefined, source.elements) };
  }
  await assertPinned(invocation);
  let result: unknown;
  try {
    result = await lint.check({ board, principal: turn.principal, screenId }, { signal });
  } catch (cause) {
    // Preserve native cancellation and trusted document diagnostics without exposing adapter exceptions.
    signal.throwIfAborted();
    if (isAbortError({ error: cause })) throw cause;
    if (cause instanceof CanvasInputError && lintInputCodes.has(cause.code)) throw cause;
    throw new CanvasLintPortError('lint', cause);
  }
  await assertPinned(invocation);
  return {
    ...validatedContrast(result, source.elements),
    ...validatedAudit(lintRecord(result, 'lint result').audit, source.elements),
  };
}

function styleFindings(element: Element, handle: string, tokens: readonly CanvasToken[], samples: ReadonlyMap<string, CanvasContrastSample>): Finding[] {
  const findings = driftFindings(element.style, tokens, handle);
  const sample = samples.get(handle);
  const contrast = sample && contrastFinding(sample);
  if (contrast) findings.push(contrast);
  return findings;
}

function lintElements({ elements, tokens, report, addressedFindings, samples }: {
  elements: readonly Element[];
  tokens: readonly CanvasToken[];
  report: Report;
  samples: ReadonlyMap<string, CanvasContrastSample>;
  addressedFindings: (handle: string, count: number) => Finding[];
}): void {
  const counts = handleCounts(elements);
  const seen = new Set<string>();
  for (const element of [...elements].sort((a, b) => a.start - b.start)) {
    const { handle } = element;
    const count = counts.get(handle ?? '') ?? 0;
    // Report a collision and its links at the first authored occurrence of the handle.
    const first = handle !== undefined && !seen.has(handle);
    const findings = elementFindings(element, count, first && count > 1);
    if (first) {
      seen.add(handle);
      findings.push(...addressedFindings(handle, count));
    }
    // A unique, valid handle makes the suggested token replacement addressable.
    if (handle !== undefined && count === 1 && !findings.some(finding => finding.code.endsWith('-handle'))) {
      findings.push(...styleFindings(element, handle, tokens, samples));
    }
    findings.sort((a, b) => a.code.localeCompare(b.code)).forEach(report);
  }
}

function lintSource({ source: { elements, coverage }, tokens, report, hotspots, screenIds, browser }: {
  source: Source; tokens: readonly CanvasToken[]; report: Report; hotspots: readonly CanvasHotspot[];
  screenIds: ReadonlySet<string>; browser: BrowserFindings;
}): void {
  const links = groupHotspots(hotspots, 'handle');
  lintElements({ elements, tokens, report, samples: browser.samples, addressedFindings: (handle, count) => {
    const matching = links.get(handle) ?? [];
    links.delete(handle);
    return [...hotspotFindings(matching, screenIds, count), ...(browser.auditByHandle.get(handle) ?? [])];
  } });
  browser.screenAudit.forEach(report);
  // Links without a source position follow authored findings. A failed scan cannot prove absence.
  const missing = coverage === 'unsafe' && !elements.length ? undefined : 0;
  for (const handle of [...links.keys()].sort()) {
    hotspotFindings(links.get(handle)!, screenIds, missing).forEach(report);
  }
}

export async function lintScreen(invocation: Invocation): Promise<CanvasScreenLint> {
  const { board, dependencies, input, context } = invocation;
  const { signal } = context;
  signal.throwIfAborted();
  const screens = input.screenId === undefined ? board.screens : [screenById({ board, screenId: id(input, 'screenId') })];
  const screenIds = new Set(board.screens.map(screen => screen.id));
  const hotspots = groupHotspots(board.hotspots, 'screenId');
  const findings: CanvasLintFinding[] = [];
  let truncated = false;
  const at = (screenId: string): Report => finding => {
    // Reserve no extra result slot. Set truncated only once another finding actually exists.
    if (findings.length === maxFindings) truncated = true;
    else findings.push({ ...finding, screenId });
  };
  const coverage: CanvasLintCoverage[] = [];
  for (const screen of screens) {
    signal.throwIfAborted();
    const source = sourceFor(dependencies.html, screen.html, signal);
    // Hosts can add optional browser audit using the same offline frame.
    // A shared deadline bounds both checks on that pinned viewport.
    const browser = await checkBrowser(invocation, screen.id, source);
    lintSource({ source, tokens: board.tokens, report: at(screen.id), browser,
      hotspots: hotspots.get(screen.id) ?? [], screenIds });
    coverage.push({ screenId: screen.id, source: source.coverage, contrast: browser.contrast, audit: browser.audit });
  }
  // A whole-board read can also find links whose source screen no longer exists.
  if (input.screenId === undefined) {
    for (const hotspot of board.hotspots.filter(row => !screenIds.has(row.screenId))) {
      const finding = hotspotFinding(hotspot, screenIds, 0);
      if (finding) at(hotspot.screenId)(finding);
    }
  }
  return { revision: board.revision, findings, coverage, truncated };
}
