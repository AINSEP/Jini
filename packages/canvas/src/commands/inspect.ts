import type {
  CanvasComputedInspection, CanvasInlineDeclaration, CanvasInspection, CanvasInstance, CanvasProbableToken,
  CanvasSnapshot, CanvasToken, CanvasTokenReference,
} from '../contracts.js';
import type { CanvasSignal, DesignCanvasDependencies } from '../ports.js';
import { assertPinned } from './export.js';
import { parseInlineStyle } from './inline-style.js';
import { id, invalid, type Input } from './input.js';
import { elementsFor, screenById } from './screen.js';

const reference = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/giu;
// A var() inside a comment or quoted string is text, not a custom-property reference.
const literal = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gu;

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function references({ declarations, tokens }: {
  declarations: readonly CanvasInlineDeclaration[];
  tokens: readonly CanvasToken[];
}): readonly CanvasTokenReference[] {
  const byName = new Map(tokens.map(token => [token.name, token]));
  const seen = new Set<string>();
  const result: CanvasTokenReference[] = [];
  for (const declaration of declarations) {
    for (const match of declaration.value.replace(literal, '').matchAll(reference)) {
      const name = match[1]!;
      const key = `${declaration.property}\u0000${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const token = byName.get(name);
      result.push({ property: declaration.property, name, ...(token ? { value: token.value } : {}) });
    }
  }
  return result;
}

function probable({ declarations, tokens }: {
  declarations: readonly CanvasInlineDeclaration[];
  tokens: readonly CanvasToken[];
}): readonly CanvasProbableToken[] {
  const seen = new Set<string>();
  const result: CanvasProbableToken[] = [];
  for (const declaration of declarations) {
    const value = normalized(declaration.value);
    for (const token of tokens) {
      if (normalized(token.value) !== value) continue;
      const key = `${declaration.property}\u0000${token.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ property: declaration.property, name: token.name, type: token.type, value: token.value });
    }
  }
  return result;
}

// Tags whose content is raw text, so a tag-looking string inside them is not an open element.
const rawText: ReadonlySet<string> = new Set([
  'script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext',
]);
const voids: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const pClosers: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure',
  'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol',
  'p', 'pre', 'section', 'table', 'ul',
]);
const implicitClose: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['p', pClosers],
  ['li', new Set(['li'])],
  ['dt', new Set(['dt', 'dd'])],
  ['dd', new Set(['dt', 'dd'])],
  ['option', new Set(['option', 'optgroup'])],
  ['optgroup', new Set(['optgroup'])],
  ['tr', new Set(['tr'])],
  ['td', new Set(['td', 'th', 'tr'])],
  ['th', new Set(['td', 'th', 'tr'])],
  ['thead', new Set(['tbody', 'tfoot'])],
  ['tbody', new Set(['tbody', 'tfoot'])],
  ['tfoot', new Set(['tbody'])],
  ['rt', new Set(['rt', 'rp'])],
  ['rp', new Set(['rt', 'rp'])],
]);
// Comments, doctypes and processing instructions are skipped; quoted attributes keep their own ">".
const htmlTag = /<!--[\s\S]*?-->|<![^>]*>|<\?[\s\S]*?\?>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gu;

interface OpenTag {
  readonly tag: string;
  readonly handle?: string;
}

function rawTextEnd({ html, tag, from }: { html: string; tag: string; from: number }): number {
  const close = new RegExp(`</${tag}\\s*>`, 'giu');
  close.lastIndex = from;
  const end = close.exec(html);
  return end ? end.index + end[0].length : html.length;
}

function closeTag(stack: OpenTag[], tag: string): void {
  const index = stack.findLastIndex(entry => entry.tag === tag);
  if (index >= 0) stack.length = index;
}

function closeImplicit(stack: OpenTag[], opening: string): void {
  for (let index = stack.length - 1; index >= 0; index--) {
    if (!implicitClose.get(stack[index]!.tag)?.has(opening)) continue;
    stack.length = index;
    return;
  }
}

function selfClosing({ tag, attributes }: { tag: string; attributes: string | undefined }): boolean {
  return voids.has(tag) || /\/\s*$/u.test(attributes ?? '');
}

// Give the inspected opening priority over raw-text and void handling so optional ancestors still close.
export function classifyAncestorTag(
  closing: string | undefined, opening: string | undefined, attributes: string | undefined, atTarget: boolean,
): { kind: 'close' | 'target' | 'raw' | 'push'; tag: string } | undefined {
  if (closing) return { kind: 'close', tag: closing.toLowerCase() };
  if (!opening) return undefined;
  const tag = opening.toLowerCase();
  if (atTarget) return { kind: 'target', tag };
  if (rawText.has(tag)) return { kind: 'raw', tag };
  if (selfClosing({ tag, attributes })) return undefined;
  return { kind: 'push', tag };
}

/** Handled ancestors of one source offset, outermost first, following element nesting in the source. */
export function ancestorHandles({ html, start, handles }: {
  html: string;
  start: number;
  handles: ReadonlyMap<number, string>;
}): readonly string[] {
  if (start < 0) return [];
  const stack: OpenTag[] = [];
  const pattern = new RegExp(htmlTag.source, 'gu');
  let match: RegExpExecArray | null;
  scan: while ((match = pattern.exec(html)) !== null && match.index <= start) {
    const [, closing, opening, attributes] = match;
    const action = classifyAncestorTag(closing, opening, attributes, match.index === start);
    switch (action?.kind) {
      case 'target':
        // The inspected opening tag closes optional ancestors even though it is not one itself.
        closeImplicit(stack, action.tag);
        break scan;
      case 'close':
        closeTag(stack, action.tag);
        break;
      case 'raw':
        pattern.lastIndex = rawTextEnd({ html, tag: action.tag, from: pattern.lastIndex });
        break;
      case 'push': {
        const { tag } = action;
        closeImplicit(stack, tag);
        const handle = handles.get(match.index);
        stack.push(handle === undefined ? { tag } : { tag, handle });
        break;
      }
    }
  }
  return stack.flatMap(entry => entry.handle === undefined ? [] : [entry.handle]);
}

// Require complete finite geometry before exposing the adapter's computed inspection.
export function validComputedBox(box: unknown): boolean {
  if (!box || typeof box !== 'object') return false;
  const { x, y, width, height } = box as Record<string, unknown>;
  return [x, y, width, height].every(side => typeof side === 'number' && Number.isFinite(side));
}

function computedInspection(value: unknown): CanvasComputedInspection {
  if (!value || typeof value !== 'object') invalid('The inspect adapter returned no computed result. Details: canvas.inspect.computed');
  const { box, styles } = value as { readonly box?: unknown; readonly styles?: unknown };
  if (!validComputedBox(box)) {
    invalid('The inspect adapter returned an invalid box. Details: canvas.inspect.box');
  }
  if (!styles || typeof styles !== 'object' || Array.isArray(styles)
    || Object.values(styles).some(entry => typeof entry !== 'string')) {
    invalid('The inspect adapter returned invalid computed styles. Details: canvas.inspect.styles');
  }
  return value as CanvasComputedInspection;
}

function linkedInstance({ board, screenId, handle }: {
  board: CanvasSnapshot; screenId: string; handle: string;
}): CanvasInstance | undefined {
  return board.instances.find(instance => instance.screenId === screenId && instance.handle === handle);
}

export async function inspectScreen({ dependencies, board, input, signal }: {
  dependencies: DesignCanvasDependencies;
  board: CanvasSnapshot;
  input: Input;
  signal: CanvasSignal;
}): Promise<CanvasInspection> {
  const screenId = id(input, 'screenId');
  const handle = id(input, 'handle');
  const screen = screenById({ board, screenId });
  const elements = elementsFor({ screen, html: dependencies.html });
  const element = elements.find(row => row.handle === handle);
  if (!element) invalid('The element handle is not on the selected screen. Details: canvas.inspect.handle-not-found');
  const declarations = parseInlineStyle(element.style?.value ?? '');
  const handles = new Map<number, string>();
  for (const row of elements) if (row.start >= 0) handles.set(row.start, row.handle);
  const instance = linkedInstance({ board, screenId, handle });
  let measured: CanvasComputedInspection | undefined;
  if (dependencies.inspect) {
    const result = await dependencies.inspect.computed({ screenId, handle }, { signal });
    await assertPinned({ dependencies, board, signal });
    measured = computedInspection(result);
  }
  return {
    revision: board.revision,
    screenId,
    handle,
    declarations,
    tokens: references({ declarations, tokens: board.tokens }),
    probableTokens: probable({ declarations, tokens: board.tokens }),
    ancestorPath: ancestorHandles({ html: screen.html, start: element.start, handles }),
    ...(instance ? { instance } : {}),
    ...(measured ? { computed: measured } : {}),
  };
}
