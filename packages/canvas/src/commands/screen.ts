import type { CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort } from '../ports.js';
import { patchInlineStyle } from './inline-style.js';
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

export function elementByHandle({ screen, html, handle }: {
  screen: CanvasScreen; html: CanvasHtmlPort; handle: string;
}): CanvasElement {
  const element = elementsFor({ screen, html }).find(row => row.handle === handle);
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

function withStyle({ source, element, value }: { source: string; element: CanvasElement; value: unknown }): string {
  const range = element.style;
  const update = patchInlineStyle({ source: range?.value ?? '', updates: styleUpdates(value) }).replaceAll('"', '&quot;');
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
  if (element.start < 0 || element.openEnd <= element.start) {
    rejectInput('canvas.handle.unsafe', `This element does not have a safe opening source range. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
  }
  if (text !== undefined) {
    if (!element.text) rejectInput('canvas.handle.unsafe', `Only a safely bounded text leaf can be edited. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
    source = source.slice(0, element.text.start) + escapeText(text) + source.slice(element.text.end);
  }
  // Text comes after the opening tag, so the original attribute offsets remain valid.
  if (style !== undefined) source = withStyle({ source, element, value: style });
  return { ...screen, html: source };
}
