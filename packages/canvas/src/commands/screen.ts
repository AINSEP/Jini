import type { CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort } from '../ports.js';
import { patchInlineStyle } from './inline-style.js';
import { invalid, record } from './input.js';

export function screenById({ board, screenId }: { board: CanvasSnapshot; screenId: string }): CanvasScreen {
  const screen = board.screens.find(row => row.id === screenId);
  if (!screen) invalid('The screen is not on the current board.');
  return screen;
}

export function replaceScreen({ board, replacement }: { board: CanvasSnapshot; replacement: CanvasScreen }): CanvasSnapshot {
  return { ...board, screens: board.screens.map(row => row.id === replacement.id ? replacement : row) };
}

export function elementsFor({ screen, html }: { screen: CanvasScreen; html: CanvasHtmlPort }): readonly CanvasElement[] {
  const elements = html.elements({ html: screen.html });
  if (new Set(elements.map(row => row.handle)).size !== elements.length) invalid('The screen contains duplicate element handles.');
  return elements;
}

export function elementByHandle({ screen, html, handle }: {
  screen: CanvasScreen; html: CanvasHtmlPort; handle: string;
}): CanvasElement {
  const element = elementsFor({ screen, html }).find(row => row.handle === handle);
  if (!element) invalid('The element handle is not on the selected screen.');
  return element;
}

// Restrict values as well as keys: custom functions, URL loads and declaration breaks are never edits.
const lengthSource = String.raw`(?:0|-?\d{1,4}(?:\.\d{1,3})?(?:px|rem|em|%))`;
const length = new RegExp(`^${lengthSource}$`, 'u');
const size = new RegExp(`^(?:auto|fit-content|${lengthSource})$`, 'u');
const insetSource = String.raw`(?:auto|0|-?\d{1,4}(?:\.\d{1,3})?(?:px|rem|em|%))`;
const insetValue = new RegExp(`^${insetSource}$`, 'u');
const insets = new RegExp(`^${insetSource}(?:\\s+${insetSource}){0,3}$`, 'u');
const trackSource = String.raw`(?:[1-9]\d?(?:\.\d{1,3})?fr|\d{1,4}(?:\.\d{1,3})?px)`;
const tracks = new RegExp(
  `^(?:repeat\\(\\s*[1-9]\\d?\\s*,\\s*(?:minmax\\(\\s*0\\s*,\\s*1fr\\s*\\)|1fr)\\s*\\)|${trackSource}(?:\\s+${trackSource}){0,11})$`,
  'u',
);
const translateSource = String.raw`(?:0|-?\d{1,3}(?:\.\d{1,3})?%|-?\d{1,4}(?:\.\d{1,3})?(?:px|rem|em))`;
const translate = new RegExp(`^${translateSource}(?:\\s+${translateSource})?$`, 'u');

// A token reference is the one function a lint fix needs: no URL and no declaration break.
const tokenReference = /^var\(\s*--[a-z][a-z0-9-]{0,63}\s*\)$/u;
const layout: ReadonlyMap<string, RegExp> = new Map([
  ...['width', 'min-width', 'max-width', 'height', 'min-height', 'max-height'].map((key): [string, RegExp] => [key, size]),
  ...['gap', 'row-gap', 'column-gap',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'].map((key): [string, RegExp] => [key, length]),
  ...['top', 'right', 'bottom', 'left', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end']
    .map((key): [string, RegExp] => [key, insetValue]),
  ['inset', insets],
  ['inset-block', insets],
  ['inset-inline', insets],
  ['display', /^(block|inline|inline-block|flex|inline-flex|grid|inline-grid|none)$/u],
  ['position', /^(static|relative|absolute|fixed|sticky)$/u],
  ['flex-direction', /^(row|row-reverse|column|column-reverse)$/u],
  ['flex-wrap', /^(wrap|nowrap|wrap-reverse)$/u],
  ['flex', /^(none|auto|initial|1 1 0|1 1 auto|0 1 auto|0 0 auto)$/u],
  ['flex-grow', /^(0|1|[2-9])$/u],
  ['flex-shrink', /^(0|1|[2-9])$/u],
  ['flex-basis', new RegExp(`^(?:auto|content|${lengthSource})$`, 'u')],
  ['align-items', /^(start|center|end|stretch|flex-start|flex-end|baseline)$/u],
  ['align-self', /^(auto|start|center|end|stretch|flex-start|flex-end|baseline)$/u],
  ['justify-content', /^(start|center|end|space-between|space-around|space-evenly|flex-start|flex-end)$/u],
  ['grid-template-columns', tracks],
  ['grid-template-rows', tracks],
  ['translate', translate],
]);

/** True when the value is the CSS length form the layout allowlist accepts. */
export function isCanvasLength(value: string): boolean {
  return length.test(value);
}

function acceptsStyle(rule: RegExp, value: string): boolean {
  return rule.test(value) || tokenReference.test(value);
}

/** Whether patchElement accepts this exact declaration, so a lint fix can name it. */
export function patchableStyle({ property, value }: { property: string; value: string }): boolean {
  const allowed = layout.get(property);
  return allowed !== undefined && acceptsStyle(allowed, value);
}

export function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function styleUpdates(value: unknown): ReadonlyMap<string, string> {
  const styles = Object.entries(record(value));
  if (styles.length === 0) invalid('Supply at least one supported layout declaration. Details: canvas.style.empty');
  return new Map(styles.map(([key, item]) => {
    const rule = layout.get(key);
    if (rule === undefined) invalid(`The ${key} property is not an allowlisted layout property. Details: canvas.style.property`);
    if (typeof item !== 'string') invalid(`The ${key} layout value must be a string. Details: canvas.style.type`);
    if (!acceptsStyle(rule, item)) invalid(`The ${key} layout value is not allowed. Details: canvas.style.value`);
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
  if (element.start < 0 || element.openEnd <= element.start) invalid('This element does not have a safe opening source range.');
  if (text !== undefined) {
    if (!element.text) invalid('Only a safely bounded text leaf can be edited.');
    source = source.slice(0, element.text.start) + escapeText(text) + source.slice(element.text.end);
  }
  // Text comes after the opening tag, so the original attribute offsets remain valid.
  if (style !== undefined) source = withStyle({ source, element, value: style });
  return { ...screen, html: source };
}
