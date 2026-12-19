import type { Invocation } from '../command-dispatch.js';
import type { CanvasInlineDeclaration, CanvasLayoutEntry, CanvasScreenLayout } from '../contracts.js';
import type { Mutation } from './mutations.js';
import { decodeStyleAttribute, literalValue, readInlineStyle } from './inline-style.js';
import { diagnosticLabel, fieldError, id, record, rejectInput, type Input } from './input.js';
import { assertComponentEdit, elementByHandle, elementsFor, patchGeneratedStyle, replaceScreen, screenById } from './screen.js';

type Updates = ReadonlyMap<string, string | null>;

function fields(input: Input, path: string, allowed: readonly string[]): void {
  const key = Object.keys(input).find(name => !allowed.includes(name));
  if (key !== undefined) fieldError(path + '.' + key, 'a declared field for this option', 'Unexpected layout field.');
}

function option<const T extends string>(value: unknown, path: string, options: readonly T[]): T {
  if (!options.includes(value as T)) fieldError(path, 'one of ' + options.join(', '), 'Unsupported layout option.');
  return value as T;
}

function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fieldError(path, `an integer from ${min} to ${max}`, 'Invalid layout number.');
  }
  return value;
}

function px(value: unknown, path: string): string {
  return integer(value, path, 0, 9999) + 'px';
}

function tracks(value: unknown, path: string): string {
  return `repeat(${integer(value, path, 1, 24)}, minmax(0, 1fr))`;
}

const containerKeys = [
  'flex-flow', 'flex-direction', 'flex-wrap', 'grid', 'grid-template', 'grid-template-areas',
  'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows',
  'gap', 'row-gap', 'column-gap', 'grid-gap', 'grid-row-gap', 'grid-column-gap',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-inline', 'padding-block', 'padding-inline-start', 'padding-inline-end',
  'padding-block-start', 'padding-block-end', 'align-items', 'justify-content',
] as const;
const spacingKeys = ['mode', 'gap', 'padding', 'align', 'justify'] as const;

function spacing(input: Input): Updates {
  return new Map([
    ['gap', px(input.gap === undefined ? 0 : input.gap, 'container.gap')],
    ['padding', px(input.padding === undefined ? 0 : input.padding, 'container.padding')],
    ['align-items', option(input.align === undefined ? 'stretch' : input.align, 'container.align', ['start', 'center', 'end', 'stretch'])],
    ['justify-content', option(input.justify === undefined ? 'start' : input.justify, 'container.justify', ['start', 'center', 'end', 'space-between'])],
  ]);
}

function stack(input: Input): Updates {
  fields(input, 'container', [...spacingKeys, 'direction', 'wrap']);
  const direction = option(input.direction === undefined ? 'row' : input.direction, 'container.direction', ['row', 'column']);
  const wrap = input.wrap === undefined ? false : input.wrap;
  if (typeof wrap !== 'boolean') fieldError('container.wrap', 'a boolean', 'Invalid stack wrapping.');
  return new Map([['display', 'flex'], ['flex-direction', direction], ['flex-wrap', wrap ? 'wrap' : 'nowrap']]);
}

function grid(input: Input): Updates {
  fields(input, 'container', [...spacingKeys, 'columns', 'rows']);
  return new Map([
    ['display', 'grid'], ['grid-template-columns', tracks(input.columns, 'container.columns')],
    ['grid-template-rows', input.rows === undefined ? null : tracks(input.rows, 'container.rows')],
  ]);
}

function containerUpdates(value: unknown): Updates {
  const input = record(value, 'container');
  const mode = option(input.mode, 'container.mode', ['none', 'stack', 'grid']);
  const reset = containerKeys.map(key => [key, null] as const);
  // A block reset clears the old layout without hiding the element.
  if (mode === 'none') {
    fields(input, 'container', ['mode']);
    return new Map([...reset, ['display', 'block']]);
  }
  return new Map([...reset, ...spacing(input), ...(mode === 'stack' ? stack(input) : grid(input))]);
}

function childUpdates(value: unknown): Updates {
  const input = record(value, 'child');
  const sizing = option(input.sizing, 'child.sizing', ['hug', 'fill', 'fixed']);
  const fixed = sizing === 'fixed';
  fields(input, 'child', fixed ? ['sizing', 'width', 'height'] : ['sizing']);
  const fill = sizing === 'fill';
  const intrinsic = fill ? 'auto' : 'fit-content';
  const alignment = fixed ? 'auto' : 'start';
  return new Map([
    ['width', fixed ? px(input.width, 'child.width') : intrinsic],
    ['height', fixed ? px(input.height, 'child.height') : intrinsic],
    ['flex-grow', null], ['flex-shrink', null], ['flex-basis', null],
    ['flex', fill ? '1 1 0' : 'none'],
    ['align-self', fill ? 'stretch' : alignment],
    ['min-width', fill ? '0' : null], ['min-height', fill ? '0' : null],
  ]);
}

function parseUpdates(input: Input): Updates {
  const { container, child } = input;
  if (container === undefined && child === undefined) rejectInput('canvas.layout.empty', 'Supply a container or child sizing.');
  return new Map([
    ...(container === undefined ? [] : containerUpdates(container)),
    ...(child === undefined ? [] : childUpdates(child)),
  ]);
}

const dimensionConflicts = ['inline-size', 'block-size', 'min-inline-size', 'min-block-size', 'place-self'];

function checkConflicts(declarations: readonly CanvasInlineDeclaration[], handle: string, input: Input): void {
  const conflicts = [
    'all',
    ...(input.child === undefined ? [] : dimensionConflicts),
    ...(input.container === undefined ? [] : ['place-items', 'place-content']),
  ];
  const conflict = declarations.find(({ property }) => conflicts.includes(property));
  // These declarations can override generated values and also express unrelated author intent.
  if (conflict) layoutConflict(conflict.property, handle);
}

function layoutConflict(property: string, handle: string): never {
  return rejectInput('canvas.layout.conflict', `Resolve ${property} on ${diagnosticLabel(handle)} before applying layout.`);
}

function checkedStyle(source: string, handle: string, updates: Updates): readonly CanvasInlineDeclaration[] {
  const decoded = decodeStyleAttribute(source);
  const declarations = readInlineStyle(decoded);
  if (source === decoded) return declarations;
  const managed = (rows: readonly CanvasInlineDeclaration[]) => rows.map(row => row.property).filter(key => updates.has(key));
  const original = managed(readInlineStyle(source, { rawAttribute: true }));
  const effective = managed(declarations);
  const mismatched = effective.find((key, index) => key !== original[index]) ?? original[effective.length];
  // Encoded names or delimiters can hide declarations from the raw source patcher.
  if (mismatched) layoutConflict(mismatched, handle);
  return declarations;
}

export function setLayout({ board, input, html }: Mutation) {
  const updates = parseUpdates(input);
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const handle = id(input, 'handle');
  const elements = elementsFor({ screen, html });
  const element = elementByHandle({ screen, html, handle, elements });
  assertComponentEdit({ board, screen, elements, element, includeDescendants: false });
  const declarations = checkedStyle(element.style?.value ?? '', handle, updates);
  checkConflicts(declarations, handle, input);
  const replacement = patchGeneratedStyle({ screen, element, updates });
  return replacement === screen ? board : replaceScreen({ board, replacement });
}

function effectiveValues(declarations: readonly CanvasInlineDeclaration[]): Map<string, string> {
  const winners = new Map<string, CanvasInlineDeclaration>();
  for (const row of declarations) {
    // A later declaration only wins against an earlier important one if it is also important.
    if (row.important || !winners.get(row.property)?.important) winners.set(row.property, row);
  }
  return new Map([...winners].map(([key, row]) => [key, literalValue(row.value).toLowerCase()]));
}

const repeatedTracks = /^repeat\(\s*(?:[1-9]|1\d|2[0-4])\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)$/u;
const fixedPx = /^\d{1,4}px$/u;

function mode(values: ReadonlyMap<string, string>): CanvasLayoutEntry['mode'] {
  const display = values.get('display');
  if (display === 'block') return 'none';
  if (display === 'flex') return 'stack';
  if (display !== 'grid' || values.has('grid') || values.has('grid-template')) return 'unknown';
  return canonicalGrid(values) ? 'grid' : 'unknown';
}

function canonicalGrid(values: ReadonlyMap<string, string>): boolean {
  const columns = values.get('grid-template-columns') ?? '';
  const rows = values.get('grid-template-rows') ?? 'none';
  return repeatedTracks.test(columns) && (rows === 'none' || repeatedTracks.test(rows));
}

function sizing(values: ReadonlyMap<string, string>): CanvasLayoutEntry['sizing'] {
  const width = values.get('width');
  const height = values.get('height');
  const flex = values.get('flex');
  const align = values.get('align-self');
  // Match the emitted values as a group so partially authored sizing stays unknown.
  if (flex !== 'none') return fillSizing(values) ? 'fill' : 'unknown';
  if (align === 'start' && width === 'fit-content' && height === width) return 'hug';
  return align === 'auto' && [width, height].every(value => fixedPx.test(value ?? '')) ? 'fixed' : 'unknown';
}

function fillSizing(values: ReadonlyMap<string, string>): boolean {
  // Fill requires the zero minima that let the item shrink below its intrinsic size.
  const expected = [['width', 'auto'], ['height', 'auto'], ['align-self', 'stretch'], ['flex', '1 1 0']] as const;
  return expected.every(([key, value]) => values.get(key) === value)
    && ['min-width', 'min-height'].every(key => /^(?:0|0px)$/u.test(values.get(key) ?? ''));
}

function layoutEntry(handle: string, style: string): CanvasLayoutEntry {
  const declarations = readInlineStyle(style);
  const values = effectiveValues(declarations);
  const position = values.get('position');
  // TODO(job 13): Decode constraint anchors. TODO(job 13, using job 06): Attach revision-bound boxes.
  return {
    handle, declarations, mode: mode(values), sizing: sizing(values),
    position: position === 'static' || position === 'relative' || position === 'absolute' ? position : 'unknown',
  };
}

export function readLayout({ board, dependencies: { html }, input, context }: Invocation): CanvasScreenLayout {
  context.signal.throwIfAborted();
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const elements = elementsFor({ screen, html });
  // A filtered read must report a missing handle instead of returning an ambiguous empty list.
  const selected = input.handle === undefined ? elements : [
    elementByHandle({ screen, html, elements, handle: id(input, 'handle') }),
  ];
  return { revision: board.revision, entries: selected.map(row =>
    layoutEntry(row.handle, decodeStyleAttribute(row.style?.value ?? ''))) };
}
