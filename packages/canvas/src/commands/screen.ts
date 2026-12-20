import type { CanvasInlineDeclaration, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort } from '../ports.js';
import { decodeStyleAttribute, patchInlineStyle, readInlineStyle } from './inline-style.js';
import { diagnosticLabel, fieldError, record, rejectInput } from './input.js';

export function screenById({ board, screenId }: { board: CanvasSnapshot; screenId: string }): CanvasScreen {
  const screen = board.screens.find(row => row.id === screenId);
  if (!screen) rejectInput('canvas.screen.missing', `The screen is not on the current board. Screen ${diagnosticLabel(screenId)} is absent from this board.`);
  return screen;
}

export function replaceScreen({ board, replacement }: { board: CanvasSnapshot; replacement: CanvasScreen }): CanvasSnapshot {
  return { ...board, screens: board.screens.map(row => row.id === replacement.id ? replacement : row) };
}

export function elementsFor({ screen, html }: { screen: CanvasScreen; html: CanvasHtmlPort }): readonly CanvasElement[] {
  const elements = html.elements({ html: screen.html });
  const seen = new Set<string>();
  for (const { handle } of elements) {
    // A repeated handle makes edits and links ambiguous even when other handles are unique.
    if (seen.has(handle)) rejectInput('canvas.handle.duplicate', `The screen contains duplicate element handles. Handle ${diagnosticLabel(handle)} occurs twice or more on ${diagnosticLabel(screen.id)}.`);
    seen.add(handle);
  }
  return elements;
}

export function elementByHandle({ screen, html, handle, elements = elementsFor({ screen, html }) }: {
  screen: CanvasScreen; html: CanvasHtmlPort; handle: string; elements?: readonly CanvasElement[];
}): CanvasElement {
  const element = elements.find(row => row.handle === handle);
  if (!element) rejectInput('canvas.handle.missing', `The element handle is not on the selected screen. Screen ${diagnosticLabel(screen.id)} has no handle ${diagnosticLabel(handle)}.`);
  return element;
}

// Restrict values as well as keys: custom functions, URL loads and declaration breaks are never edits.
const length = /^(?:0|-?\d{1,4}(?:\.\d{1,3})?(?:px|rem|em|%))$/u;
const layout: ReadonlyMap<string, RegExp> = new Map([
  ...['width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'gap', 'row-gap', 'column-gap',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'].map((key): [string, RegExp] => [key, length]),
  ['display', /^(block|inline|inline-block|flex|inline-flex|grid|none)$/u],
  ['flex-direction', /^(row|row-reverse|column|column-reverse)$/u],
  ['flex-wrap', /^(wrap|nowrap|wrap-reverse)$/u],
  ['align-items', /^(start|center|end|stretch|flex-start|flex-end|baseline)$/u],
  ['justify-content', /^(start|center|end|space-between|space-around|space-evenly|flex-start|flex-end)$/u],
]);

export function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function styleUpdates(value: unknown): ReadonlyMap<string, string> {
  const styles = Object.entries(record(value, 'style'));
  if (styles.length === 0) fieldError('style', 'a nonempty object of layout declarations', 'Supply at least one supported layout declaration.');
  return new Map(styles.map(([key, item]) => {
    if (typeof item !== 'string' || !layout.get(key)?.test(item)) fieldError(`style.${key}`, 'a supported layout declaration', 'Unsupported layout property or value.');
    return [key, item] as const;
  }));
}

function withStyle({ source, element, updates }: {
  source: string; element: CanvasElement; updates: ReadonlyMap<string, string | null>;
}): string {
  const range = element.style;
  const update = patchInlineStyle({ source: range?.value ?? '', updates }).replaceAll('"', '&quot;');
  if (!range) {
    // A self-closing slash must stay last in the opening tag.
    const close = element.openEnd - (source[element.openEnd - 2] === '/' ? 2 : 1);
    return source.slice(0, close) + ` style="${update}"` + source.slice(close);
  }
  return source.slice(0, range.start) + `style="${update}"` + source.slice(range.end);
}

export function patchElement({ screen, element, text, style }: {
  screen: CanvasScreen; element: CanvasElement; text?: string | undefined; style?: unknown;
}): CanvasScreen {
  let source = screen.html;
  assertOpening(element, source);
  if (text !== undefined) {
    if (!element.text) rejectInput('canvas.handle.unsafe', `Only a safely bounded text leaf can be edited. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
    source = source.slice(0, element.text.start) + escapeText(text) + source.slice(element.text.end);
  }
  // Text comes after the opening tag, so the original attribute offsets remain valid.
  if (style !== undefined) source = withStyle({ source, element, updates: styleUpdates(style) });
  return { ...screen, html: source };
}

function assertOpening(element: CanvasElement, source: string): void {
  if (element.start < 0 || element.openEnd <= element.start || element.openEnd > source.length) {
    rejectInput('canvas.handle.unsafe', `This element does not have a safe opening source range. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
  }
}

export function patchGeneratedStyle({ screen, element, updates }: {
  screen: CanvasScreen; element: CanvasElement; updates: ReadonlyMap<string, string | null>;
}): CanvasScreen {
  assertOpening(element, screen.html);
  const html = withStyle({ source: screen.html, element, updates });
  return html === screen.html ? screen : { ...screen, html };
}

function assertUnowned(handle: string): never {
  return rejectInput('canvas.component.owned', `Edit ${diagnosticLabel(handle)} through its component or detach it first.`);
}

function encloses(owner: CanvasElement, child: CanvasElement): boolean {
  const range = owner.inner ?? owner.text;
  return range !== undefined && child.start >= range.start && child.openEnd <= range.end && child.start >= 0;
}

export function assertComponentEdit({ board, screen, elements, element, includeDescendants }: {
  board: CanvasSnapshot; screen: CanvasScreen; elements: readonly CanvasElement[]; element: CanvasElement;
  includeDescendants: boolean;
}): void {
  const linked = new Set(board.instances.filter(row => row.screenId === screen.id).map(row => row.handle));
  for (const root of elements) {
    if (!linked.has(root.handle)) continue;
    // Binding outside a linked descendant would overwrite it. Styling an ancestor is allowed.
    if (encloses(root, element) || (includeDescendants && encloses(element, root))) assertUnowned(element.handle);
  }
}

function linkedBytes(screen: CanvasScreen, element: CanvasElement | undefined): string {
  const range = element?.inner ?? element?.text;
  // When the old binding lacks a proven range, require detach before replacing its screen HTML.
  if (!range) assertUnowned(element?.handle ?? screen.id);
  return screen.html.slice(range.start, range.end);
}

export function assertHostHtmlPatch({ board, before, after, html }: {
  board: CanvasSnapshot; before: CanvasScreen; after: CanvasScreen; html: CanvasHtmlPort;
}): void {
  if (before.html === after.html) return;
  const links = board.instances.filter(row => row.screenId === before.id);
  const hotspots = board.hotspots.filter(row => row.screenId === before.id);
  if (links.length + hotspots.length === 0) return;
  const source = new Map(elementsFor({ screen: before, html }).map(row => [row.handle, row]));
  const elements = elementsFor({ screen: after, html });
  const next = new Map(elements.map(row => [row.handle, row]));
  for (const { handle } of [...links, ...hotspots]) {
    if (!next.has(handle)) rejectInput('canvas.component.referenced-handle',
      `The screen HTML would remove the referenced element "${diagnosticLabel(handle)}".`);
  }
  for (const { handle } of links) {
    const root = next.get(handle)!;
    // Opening attributes such as style belong to the screen. Linked inner bytes have a single writer.
    if (linkedBytes(before, source.get(handle)) !== linkedBytes(after, root)) assertUnowned(handle);
  }
}

export function checkedStyle(source: string, handle: string, updates: ReadonlyMap<string, string | null>): readonly CanvasInlineDeclaration[] {
  const decoded = decodeStyleAttribute(source);
  const declarations = readInlineStyle(decoded);
  if (source === decoded) return declarations;
  const managed = (rows: readonly CanvasInlineDeclaration[]) => rows.map(row => row.property).filter(key => updates.has(key));
  const original = managed(readInlineStyle(source, { rawAttribute: true }));
  const effective = managed(declarations);
  const mismatched = effective.find((key, index) => key !== original[index]) ?? original[effective.length];
  // Encoded names or delimiters can hide declarations from the raw source patcher.
  if (mismatched) rejectInput('canvas.layout.conflict',
    `Resolve ${mismatched} on ${diagnosticLabel(handle)} before applying layout.`);
  return declarations;
}
