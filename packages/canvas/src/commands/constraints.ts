import type { CanvasConstraintAxis, CanvasInlineDeclaration, CanvasLayoutEntry } from '../contracts.js';
import { diagnosticLabel, fieldError, choice, id, record, rejectInput, type Input } from './input.js';
import type { Mutation } from './mutations.js';
import { assertComponentEdit, checkedStyle, elementByHandle, elementsFor, patchGeneratedStyle, replaceScreen, screenById } from './screen.js';

const axes = {
  horizontal: ['left', 'right', 'width'],
  vertical: ['top', 'bottom', 'height'],
} as const;
type AxisName = keyof typeof axes;
type Updates = Map<string, string | null>;
const pins = ['start', 'end', 'center', 'stretch', 'scale'] as const;
const axisFields = {
  center: ['pin'], start: ['pin', 'offset'], end: ['pin', 'offset'],
  stretch: ['pin', 'start', 'end'], scale: ['pin', 'start', 'end'],
} satisfies Record<typeof pins[number], string[]>;
const offsets = { min: -100000, max: 100000 };
const pixels = { min: 0, max: 9999, integer: true };
const percentage = { min: 0, max: 100 };
const ownership = '/*canvas-constraints*/';
const translations: ReadonlySet<string> = new Set(['-50% 0', '0 -50%', '-50% -50%']);
const conflicts: ReadonlySet<string> = new Set([
  'all', 'inset', 'inset-inline', 'inset-block', 'inset-inline-start', 'inset-inline-end',
  'inset-block-start', 'inset-block-end',
]);

function bounded(value: unknown, path: string, bounds: { min: number; max: number; integer?: boolean }): number {
  const { min, max, integer } = bounds;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fieldError(path, `a number from ${min} to ${max}`, 'Invalid constraint offset.');
  }
  // Stretch edges accept whole CSS pixels.
  if (integer && !Number.isInteger(value)) fieldError(path, 'an integer', 'Invalid constraint offset.');
  return value;
}

function axisInput(value: unknown, name: AxisName): CanvasConstraintAxis {
  const input = record(value, name);
  const pin = choice({ [name + '.pin']: input.pin }, name + '.pin', pins);
  const fields = axisFields[pin];
  const extra = Object.keys(input).find(key => !fields.includes(key));
  if (extra !== undefined) fieldError(name + '.' + extra, 'a declared field for this pin', 'Unexpected constraint field.');
  if (pin === 'center') return { pin };
  if (pin === 'start' || pin === 'end') return { pin, offset: bounded(input.offset, name + '.offset', offsets) };
  return dualInput(pin, input, name);
}

function dualInput(pin: 'stretch' | 'scale', input: Input, name: AxisName): CanvasConstraintAxis {
  const range = pin === 'scale' ? percentage : pixels;
  const start = bounded(input.start, name + '.start', range);
  const end = bounded(input.end, name + '.end', range);
  // A scale pair needs positive space between the two percentage edges.
  if (pin === 'scale' && start + end >= 100) {
    rejectInput('canvas.constraints.scale', `Percentage offsets on ${name} must total less than 100.`);
  }
  return { pin, start, end };
}

function pinAxis(updates: Updates, name: AxisName, axis: CanvasConstraintAxis): void {
  const [start, end, dimension] = axes[name];
  switch (axis.pin) {
    case 'start': updates.set(start, axis.offset + 'px'); return;
    case 'end': updates.set(end, axis.offset + 'px'); return;
    case 'center': updates.set(start, '50%'); return;
    default: {
      // Opposing insets size an absolutely positioned element only when its dimension is auto.
      const unit = axis.pin === 'stretch' ? 'px' : '%';
      updates.set(start, axis.start + unit);
      updates.set(end, axis.end + unit);
      updates.set(dimension, 'auto');
    }
  }
}

function constraintUpdates(input: Input): Updates {
  const position = choice(input, 'position', ['static', 'relative', 'absolute']);
  const updates: Updates = new Map([
    ['position', position], ['top', null], ['right', null], ['bottom', null], ['left', null], ['translate', null],
  ]);
  // In-flow positioning takes no axis payload and clears previous pins.
  if (position !== 'absolute') {
    const axis = ['horizontal', 'vertical'].find(name => Object.hasOwn(input, name));
    if (axis) fieldError(axis, 'omitted unless position is absolute', 'Unexpected constraint axis.');
    return updates;
  }
  const horizontal = axisInput(input.horizontal, 'horizontal');
  const vertical = axisInput(input.vertical, 'vertical');
  pinAxis(updates, 'horizontal', horizontal);
  pinAxis(updates, 'vertical', vertical);
  const x = horizontal.pin === 'center' ? '-50%' : '0';
  const y = vertical.pin === 'center' ? '-50%' : '0';
  // Track ownership in the declaration so resets can distinguish authored translations.
  if (x !== '0' || y !== '0') updates.set('translate', ownership + x + ' ' + y);
  return updates;
}

function ownedTranslate(value: string): boolean {
  return value.startsWith(ownership) && translations.has(value.slice(ownership.length));
}

function conflictingProperty(declarations: readonly CanvasInlineDeclaration[], updates: Updates): string | undefined {
  const blocked = new Set(conflicts);
  // Logical dimensions can prevent the generated auto dimensions from taking effect.
  if (updates.has('width')) blocked.add('inline-size');
  if (updates.has('height')) blocked.add('block-size');
  return declarations.find(({ property, value }) =>
    blocked.has(property) || (property === 'translate' && !ownedTranslate(value)))?.property;
}

export function setConstraints({ board, input, html }: Mutation) {
  const updates = constraintUpdates(input);
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const handle = id(input, 'handle');
  const elements = elementsFor({ screen, html });
  const element = elementByHandle({ screen, html, handle, elements });
  assertComponentEdit({ board, screen, elements, element, includeDescendants: false });
  const declarations = checkedStyle(element.style?.value ?? '', handle, updates);
  const conflict = conflictingProperty(declarations, updates);
  // Logical insets and authored translation can override the generated pins.
  if (conflict) rejectInput('canvas.layout.conflict', `Resolve ${conflict} on ${diagnosticLabel(handle)} before applying layout.`);
  const replacement = patchGeneratedStyle({ screen, element, updates });
  return replacement === screen ? board : replaceScreen({ board, replacement });
}

const cssNumber = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(px|%)$/u;
function edge(value: string | undefined, unit: 'px' | '%'): number {
  const match = cssNumber.exec(value ?? '');
  return match?.[2] === unit ? Number(match[1]) : NaN;
}

function inRange(value: number, { min, max }: { min: number; max: number }): boolean {
  return value >= min && value <= max;
}

function dualPin(start: string, end: string): CanvasConstraintAxis | undefined {
  const px = [edge(start, 'px'), edge(end, 'px')] as const;
  // A dual pin is recognized only when both edges use the same supported unit.
  if (px.every(value => Number.isInteger(value) && inRange(value, pixels))) return { pin: 'stretch', start: px[0], end: px[1] };
  const percent = [edge(start, '%'), edge(end, '%')] as const;
  if (percent.every(value => inRange(value, percentage)) && percent[0] + percent[1] < 100) {
    return { pin: 'scale', start: percent[0], end: percent[1] };
  }
  return undefined;
}

function readAxis(values: ReadonlyMap<string, string>, name: AxisName, center: boolean): CanvasConstraintAxis | undefined {
  const [startKey, endKey, dimension] = axes[name];
  const start = values.get(startKey);
  const end = values.get(endKey);
  if (center) return start === '50%' && end === undefined ? { pin: 'center' } : undefined;
  if (start === undefined) return singlePin('end', end);
  if (end === undefined) return singlePin('start', start);
  // Two edges only describe a managed dual pin when the dimension is auto.
  return values.get(dimension) === 'auto' ? dualPin(start, end) : undefined;
}

function singlePin(pin: 'start' | 'end', value: string | undefined): CanvasConstraintAxis | undefined {
  const offset = edge(value, 'px');
  return inRange(offset, offsets) ? { pin, offset } : undefined;
}

export function readAnchors(values: ReadonlyMap<string, string>): CanvasLayoutEntry['anchors'] {
  if (values.get('position') !== 'absolute' || [...conflicts].some(key => values.has(key))) return undefined;
  const translate = values.get('translate');
  // Unknown translation changes the effective geometry of both axes.
  if (translate !== undefined && !translations.has(translate)) return undefined;
  const [x, y] = (translate ?? '0 0').split(' ');
  const horizontal = readAxis(values, 'horizontal', x === '-50%');
  const vertical = readAxis(values, 'vertical', y === '-50%');
  return horizontal && vertical ? { horizontal, vertical } : undefined;
}
