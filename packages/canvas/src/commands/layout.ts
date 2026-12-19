import type {
  CanvasHorizontalAnchor, CanvasLayoutBox, CanvasLayoutEntry, CanvasLayoutMode, CanvasLayoutReport, CanvasLayoutSizing,
  CanvasSnapshot, CanvasVerticalAnchor,
} from '../contracts.js';
import type { CanvasElement, CanvasSignal, DesignCanvasDependencies } from '../ports.js';
import { parseInlineStyle } from './inline-style.js';
import { id, invalid, type Input } from './input.js';
import type { Mutation } from './mutations.js';
import { elementByHandle, elementsFor, isCanvasLength, patchElement, replaceScreen, screenById } from './screen.js';

const MAX_PIXELS = 9999;
const MAX_TRACKS = 24;

type HorizontalMode = 'left' | 'right' | 'center' | 'stretch' | 'scale';
type VerticalMode = 'top' | 'bottom' | 'center' | 'stretch' | 'scale';

const modes = ['stack', 'grid', 'none'] as const;
const directions = ['row', 'column', 'row-reverse', 'column-reverse'] as const;
const alignments = ['start', 'center', 'end', 'stretch', 'baseline'] as const;
const distributions = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'] as const;
const sizings = ['hug', 'fill', 'fixed'] as const;
const positions = ['absolute', 'relative', 'static'] as const;
const horizontalModes = ['left', 'right', 'center', 'stretch', 'scale'] as const;
const verticalModes = ['top', 'bottom', 'center', 'stretch', 'scale'] as const;
const sides = ['top', 'right', 'bottom', 'left'] as const;
const containerOnly = ['direction', 'wrap', 'columns', 'rows', 'gap', 'align', 'justify'] as const;

const aligned: Record<(typeof alignments)[number], string> = {
  start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', baseline: 'baseline',
};
const distributed: Record<(typeof distributions)[number], string> = {
  start: 'flex-start', center: 'center', end: 'flex-end',
  'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly',
};

function option<const T extends string>(input: Input, key: string, choices: readonly T[], code: string): T {
  const value = input[key];
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) {
    invalid(`The ${key} value must be one of ${choices.join(', ')}. Details: ${code}`);
  }
  return value as T;
}

function flag(input: Input, key: string, code: string): boolean {
  const value = input[key];
  if (typeof value !== 'boolean') invalid(`The ${key} value must be true or false. Details: ${code}`);
  return value;
}

function pixels(input: Input, key: string, code: string): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_PIXELS) {
    invalid(`The ${key} value must be a number from 0 to ${MAX_PIXELS} in CSS pixels. Details: ${code}`);
  }
  const text = `${value}px`;
  if (!isCanvasLength(text)) invalid(`The ${key} value needs at most three decimals. Details: ${code}`);
  return text;
}

function offset(input: Input, key: string): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !isCanvasLength(value)) {
    invalid(`The ${key} offset must be a CSS length such as 16px or 10%. Details: canvas.constraints.${key}`);
  }
  return value;
}

function trackCount(input: Input, key: 'columns' | 'rows'): number {
  const value = input[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_TRACKS) {
    invalid(`The ${key} value must be a whole number from 1 to ${MAX_TRACKS}. Details: canvas.layout.${key}`);
  }
  return value;
}

function padding(input: Input, result: Record<string, string>): void {
  const all = pixels(input, 'padding', 'canvas.layout.padding');
  if (all !== undefined) result.padding = all;
  for (const side of sides) {
    const key = `padding${side[0]!.toUpperCase()}${side.slice(1)}`;
    const value = pixels(input, key, `canvas.layout.padding-${side}`);
    if (value !== undefined) result[`padding-${side}`] = value;
  }
}

function fixedSize({ width, height, result }: { width?: string | undefined; height?: string | undefined; result: Record<string, string> }): void {
  if (width === undefined && height === undefined) invalid('Fixed sizing needs a width or height. Details: canvas.layout.fixed-size');
  result.flex = 'none';
  // Reset the other dimension so a previous hug or fill cannot defeat this one.
  result.width = width ?? 'auto';
  result.height = height ?? 'auto';
}

function hugSize({ width, height, result }: { width?: string | undefined; height?: string | undefined; result: Record<string, string> }): void {
  if (width !== undefined || height !== undefined) invalid('Hug sizing derives its size from content; remove width and height. Details: canvas.layout.hug-size');
  result.width = 'fit-content';
  result.height = 'fit-content';
  result.flex = 'none';
}

function fillSize({ width, height, result }: { width?: string | undefined; height?: string | undefined; result: Record<string, string> }): void {
  if (width !== undefined || height !== undefined) invalid('Fill sizing stretches to the parent; remove width and height. Details: canvas.layout.fill-size');
  result.flex = '1 1 0';
  result['align-self'] = 'stretch';
  result.width = 'auto';
  result.height = 'auto';
}

function childSizing(input: Input, result: Record<string, string>): void {
  const width = pixels(input, 'width', 'canvas.layout.width');
  const height = pixels(input, 'height', 'canvas.layout.height');
  const sizing = input.sizing === undefined ? undefined : option(input, 'sizing', sizings, 'canvas.layout.sizing');
  if (sizing === 'hug') hugSize({ width, height, result });
  else if (sizing === 'fill') fillSize({ width, height, result });
  else if (sizing === 'fixed' || width !== undefined || height !== undefined) fixedSize({ width, height, result });
}

function stackLayout({ input, result }: { input: Input; result: Record<string, string> }): void {
  result.display = 'flex';
  result['flex-direction'] = input.direction === undefined ? 'row' : option(input, 'direction', directions, 'canvas.layout.direction');
  if (input.wrap !== undefined) result['flex-wrap'] = flag(input, 'wrap', 'canvas.layout.wrap') ? 'wrap' : 'nowrap';
  if (input.columns !== undefined || input.rows !== undefined) {
    invalid('A stack layout has one direction; columns and rows apply to grid mode. Details: canvas.layout.stack-grid');
  }
}

function gridLayout({ input, result }: { input: Input; result: Record<string, string> }): void {
  result.display = 'grid';
  if (input.direction !== undefined) invalid('A grid layout does not take a flex direction. Details: canvas.layout.grid-direction');
  if (input.wrap !== undefined) invalid('A grid layout wraps by its tracks, not flex-wrap. Details: canvas.layout.grid-wrap');
  if (input.columns !== undefined) result['grid-template-columns'] = `repeat(${trackCount(input, 'columns')}, 1fr)`;
  if (input.rows !== undefined) result['grid-template-rows'] = `repeat(${trackCount(input, 'rows')}, 1fr)`;
}

function plainLayout({ input, result }: { input: Input; result: Record<string, string> }): void {
  result.display = 'block';
  const layoutOnly = containerOnly.filter(key => input[key] !== undefined);
  if (layoutOnly.length) invalid(`Mode none removes container layout; remove ${layoutOnly.join(', ')}. Details: canvas.layout.none`);
}

function container({ input, result }: { input: Input; result: Record<string, string> }): void {
  const mode = option(input, 'mode', modes, 'canvas.layout.mode');
  if (mode === 'stack') stackLayout({ input, result });
  else if (mode === 'grid') gridLayout({ input, result });
  else plainLayout({ input, result });
  if (mode === 'none') return;
  const gap = pixels(input, 'gap', 'canvas.layout.gap');
  if (gap !== undefined) result.gap = gap;
  if (input.align !== undefined) result['align-items'] = aligned[option(input, 'align', alignments, 'canvas.layout.align')];
  if (input.justify !== undefined) result['justify-content'] = distributed[option(input, 'justify', distributions, 'canvas.layout.justify')];
}

function layoutStyle(input: Input): Record<string, string> {
  const result: Record<string, string> = {};
  container({ input, result });
  padding(input, result);
  childSizing(input, result);
  return result;
}

export function applyLayout({ board, input, html }: Mutation): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const element = elementByHandle({ screen, html, handle: id(input, 'handle') });
  return replaceScreen({ board, replacement: patchElement({ screen, element, style: layoutStyle(input) }) });
}

function scaleEdges(start: string | undefined, end: string | undefined): readonly [string, string] {
  const first = start ?? '0%';
  const second = end ?? '0%';
  if (!first.endsWith('%') || !second.endsWith('%')) invalid('A scale constraint pins both edges in percentages. Details: canvas.constraints.scale-unit');
  return [first, second];
}

interface AxisInput {
  mode?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  startName: 'left' | 'top';
  endName: 'right' | 'bottom';
}

// Reset the opposing edge when a constraint deliberately pins only one side.
export function pinnedEdges(pin: string, opposite: string, offset: string | undefined, conflict: string | undefined): Record<string, string> {
  if (conflict !== undefined) invalid(`A ${pin} constraint does not take a ${opposite} offset. Details: canvas.constraints.conflicting-edge`);
  return { [pin]: offset ?? '0px', [opposite]: 'auto' };
}

// Keep authored offsets when no explicit anchoring mode was supplied.
export function offsetEdges({ start, end, startName, endName }: AxisInput): Record<string, string> {
  if (start !== undefined) return { [startName]: start, [endName]: end ?? 'auto' };
  if (end !== undefined) return { [endName]: end, [startName]: 'auto' };
  return {};
}

// Resolve mode-specific defaults before sizing the axis.
export function axisEdges({ mode, start, end, startName, endName }: AxisInput): Record<string, string> {
  if (mode === 'center') {
    if (start !== undefined) invalid(`A centered constraint is pinned at 50%; supply no ${startName} offset. Details: canvas.constraints.center-offset`);
    return { [startName]: '50%', [endName]: 'auto' };
  }
  if (mode === 'stretch') return { [startName]: start ?? '0px', [endName]: end ?? '0px' };
  if (mode === 'scale') {
    const [first, second] = scaleEdges(start, end);
    return { [startName]: first, [endName]: second };
  }
  if (mode === startName) return pinnedEdges(startName, endName, start, end);
  if (mode === endName) return pinnedEdges(endName, startName, end, start);
  return offsetEdges({ start, end, startName, endName });
}

function axis(input: AxisInput): Record<string, string> {
  const { mode, start, end, startName } = input;
  const result = axisEdges(input);
  // Opposing edges can size the box only when this axis has no fixed dimension.
  if (mode === 'stretch' || mode === 'scale' || (start !== undefined && end !== undefined)) {
    result[startName === 'left' ? 'width' : 'height'] = 'auto';
  }
  return result;
}

interface ConstraintInput {
  readonly horizontal?: HorizontalMode | undefined;
  readonly vertical?: VerticalMode | undefined;
  readonly left?: string | undefined;
  readonly right?: string | undefined;
  readonly top?: string | undefined;
  readonly bottom?: string | undefined;
}

function constraintInput(input: Input): ConstraintInput {
  const result: ConstraintInput = {
    ...(input.horizontal === undefined ? {} : { horizontal: option(input, 'horizontal', horizontalModes, 'canvas.constraints.horizontal') }),
    ...(input.vertical === undefined ? {} : { vertical: option(input, 'vertical', verticalModes, 'canvas.constraints.vertical') }),
    ...(input.left === undefined ? {} : { left: offset(input, 'left') }),
    ...(input.right === undefined ? {} : { right: offset(input, 'right') }),
    ...(input.top === undefined ? {} : { top: offset(input, 'top') }),
    ...(input.bottom === undefined ? {} : { bottom: offset(input, 'bottom') }),
  };
  if ([result.horizontal, result.vertical, result.left, result.right, result.top, result.bottom].every(value => value === undefined)) {
    invalid('Supply a horizontal or vertical constraint, or an edge offset. Details: canvas.constraints.empty');
  }
  return result;
}

// Preserve an untouched axis's translation when editing a constraint on the other axis.
export function axisTranslation(
  mode: string | undefined, start: string | undefined, end: string | undefined, previous: string | undefined, index: 0 | 1,
): string {
  if (mode || start || end) return mode === 'center' ? '-50%' : '0';
  return translateAxis(previous, index) ?? '0';
}

function translation(anchor: ConstraintInput, previous: string | undefined): string | undefined {
  if (previous === 'none') previous = undefined;
  if (!previous && anchor.horizontal !== 'center' && anchor.vertical !== 'center') return undefined;
  const x = axisTranslation(anchor.horizontal, anchor.left, anchor.right, previous, 0);
  const y = axisTranslation(anchor.vertical, anchor.top, anchor.bottom, previous, 1);
  return `${x} ${y}`;
}

function staticStyle(input: Input, element: CanvasElement): Record<string, string> {
  const given = ['horizontal', 'vertical', 'left', 'right', 'top', 'bottom'].filter(key => input[key] !== undefined);
  if (given.length) invalid(`Static positioning ignores ${given.join(', ')}. Use absolute or relative. Details: canvas.constraints.static`);
  const translate = declarations(element).has('translate') ? { translate: '0 0' } : {};
  return { position: 'static', left: 'auto', right: 'auto', top: 'auto', bottom: 'auto', ...translate };
}

function constraintStyle(input: Input, element: CanvasElement): Record<string, string> {
  const position = input.position === undefined ? 'absolute' : option(input, 'position', positions, 'canvas.constraints.position');
  if (position === 'static') return staticStyle(input, element);
  const anchor = constraintInput(input);
  const result: Record<string, string> = {
    position,
    ...axis({ mode: anchor.horizontal, start: anchor.left, end: anchor.right, startName: 'left', endName: 'right' }),
    ...axis({ mode: anchor.vertical, start: anchor.top, end: anchor.bottom, startName: 'top', endName: 'bottom' }),
  };
  const translate = translation(anchor, declarations(element).get('translate'));
  if (translate !== undefined) result.translate = translate;
  return result;
}

export function applyConstraints({ board, input, html }: Mutation): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const element = elementByHandle({ screen, html, handle: id(input, 'handle') });
  return replaceScreen({ board, replacement: patchElement({ screen, element, style: constraintStyle(input, element) }) });
}

function declarations(element: CanvasElement): ReadonlyMap<string, string> {
  return new Map(parseInlineStyle(element.style?.value ?? '').map(row => [row.property, row.value] as const));
}

function displayMode(display: string): CanvasLayoutMode {
  if (display === 'flex' || display === 'inline-flex') return 'stack';
  if (display === 'grid' || display === 'inline-grid') return 'grid';
  return display === 'none' ? 'none' : 'block';
}

function edge(styles: ReadonlyMap<string, string>, key: string, shorthand: string | undefined): string | undefined {
  const value = styles.get(key) ?? shorthand;
  return value === undefined || value === 'auto' ? undefined : value;
}

function edgeValues(styles: ReadonlyMap<string, string>): Pick<ConstraintInput, 'left' | 'right' | 'top' | 'bottom'> {
  const inset = styles.get('inset');
  const [top, right = top, bottom = top, left = right] = inset?.trim().split(/\s+/u) ?? [];
  return { top: edge(styles, 'top', top), right: edge(styles, 'right', right), bottom: edge(styles, 'bottom', bottom), left: edge(styles, 'left', left) };
}

function translateAxis(value: string | undefined, index: 0 | 1): string | undefined {
  return value?.trim().split(/\s+/u)[index];
}

// Both axes use the same precedence when interpreting authored pins and translations.
export function reportedAnchor<Start extends 'left' | 'top', End extends 'right' | 'bottom'>(
  start: string | undefined, end: string | undefined, styles: ReadonlyMap<string, string>,
  index: 0 | 1, startName: Start, endName: End,
): Start | End | 'scale' | 'stretch' | 'center' | 'auto' {
  if (start !== undefined && end !== undefined) {
    return start.endsWith('%') && end.endsWith('%') ? 'scale' : 'stretch';
  }
  if (start !== undefined) return translateAxis(styles.get('translate'), index)?.includes('-50%') ? 'center' : startName;
  return end === undefined ? 'auto' : endName;
}

function horizontalAnchor(styles: ReadonlyMap<string, string>, edges: ReturnType<typeof edgeValues>): CanvasHorizontalAnchor {
  return reportedAnchor(edges.left, edges.right, styles, 0, 'left', 'right');
}

function verticalAnchor(styles: ReadonlyMap<string, string>, edges: ReturnType<typeof edgeValues>): CanvasVerticalAnchor {
  return reportedAnchor(edges.top, edges.bottom, styles, 1, 'top', 'bottom');
}

function isFixed(value: string | undefined): boolean {
  return value !== undefined && /^\d{1,4}(?:\.\d{1,3})?px$/u.test(value);
}

function sizingMode(styles: ReadonlyMap<string, string>): CanvasLayoutSizing {
  // Explicit dimensions win over a leftover stretch, so a later fixed or hug edit is reported honestly.
  if (styles.get('width') === 'fit-content' || styles.get('height') === 'fit-content') return 'hug';
  if (isFixed(styles.get('width')) || isFixed(styles.get('height'))) return 'fixed';
  if (styles.get('flex') === '1 1 0' || styles.get('align-self') === 'stretch') return 'fill';
  return 'auto';
}

function gridColumns(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const repeat = /^repeat\(\s*(\d{1,2})\s*,/u.exec(value);
  return repeat ? Number(repeat[1]) : value.trim().split(/\s+/u).filter(Boolean).length;
}

function wrapMode(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  return value === 'wrap' || value === 'wrap-reverse';
}

function anchors({ pinned, styles, edges }: {
  pinned: boolean; styles: ReadonlyMap<string, string>; edges: ReturnType<typeof edgeValues>;
}): Pick<CanvasLayoutEntry, 'horizontal' | 'vertical'> {
  return pinned ? { horizontal: horizontalAnchor(styles, edges), vertical: verticalAnchor(styles, edges) } : {};
}

function present<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : { [key]: value } as Record<K, V>;
}

function layoutEntry({ element, box }: { element: CanvasElement; box?: CanvasLayoutBox | undefined }): CanvasLayoutEntry {
  const styles = declarations(element);
  const display = styles.get('display') ?? 'block';
  const mode = displayMode(display);
  const position = styles.get('position') ?? 'static';
  const columns = mode === 'grid' ? gridColumns(styles.get('grid-template-columns')) : undefined;
  const wrap = mode === 'stack' ? wrapMode(styles.get('flex-wrap')) : undefined;
  const direction = mode === 'stack' ? styles.get('flex-direction') : undefined;
  return {
    handle: element.handle,
    mode,
    display,
    position,
    sizing: sizingMode(styles),
    ...present('direction', direction),
    ...present('gap', styles.get('gap')),
    ...present('align', styles.get('align-items')),
    ...present('justify', styles.get('justify-content')),
    ...present('wrap', wrap),
    ...present('columns', columns),
    ...anchors({ pinned: position === 'absolute' || position === 'fixed', styles, edges: edgeValues(styles) }),
    ...present('box', box),
  };
}

function boxOf(value: unknown): CanvasLayoutBox {
  const box = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const values = ['x', 'y', 'width', 'height'].map(side => box?.[side]);
  if (values.some(side => typeof side !== 'number' || !Number.isFinite(side))) {
    invalid('The layout adapter returned an invalid box. Details: canvas.layout.box');
  }
  const [x, y, width, height] = values as number[];
  return { x: x!, y: y!, width: width!, height: height! };
}

function measurements(value: unknown, handles: readonly string[]): ReadonlyMap<string, CanvasLayoutBox> {
  if (!Array.isArray(value)) invalid('The layout adapter returned no geometry list. Details: canvas.layout.geometry');
  const allowed = new Set(handles);
  const result = new Map<string, CanvasLayoutBox>();
  for (const row of value) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) invalid('The layout adapter returned an invalid measurement. Details: canvas.layout.geometry');
    const { handle, box } = row as { handle?: unknown; box?: unknown };
    if (typeof handle !== 'string' || !allowed.has(handle)) invalid('The layout adapter measured a handle that was not requested. Details: canvas.layout.handle');
    if (result.has(handle)) invalid('The layout adapter measured the same handle twice. Details: canvas.layout.handle');
    result.set(handle, boxOf(box));
  }
  return result;
}

export async function readLayout({ dependencies, board, input, signal }: {
  dependencies: DesignCanvasDependencies; board: CanvasSnapshot; input: Input; signal: CanvasSignal;
}): Promise<CanvasLayoutReport> {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const filter = input.handle === undefined ? undefined : id(input, 'handle');
  const elements = elementsFor({ screen, html: dependencies.html });
  const selected = filter === undefined ? elements : elements.filter(row => row.handle === filter);
  if (selected.length === 0) invalid('The element handle is not on the selected screen. Details: canvas.layout.handle-not-found');
  const handles = selected.map(row => row.handle);
  const boxes = dependencies.layout === undefined
    ? new Map<string, CanvasLayoutBox>()
    : measurements(await dependencies.layout.measure({ screenId: screen.id, handles }, { signal }), handles);
  return { revision: board.revision, screenId: screen.id, handles: selected.map(element => layoutEntry({ element, box: boxes.get(element.handle) })) };
}
