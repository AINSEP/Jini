import type { BoardArrangement } from './commands/board.js';
import type { CanvasComponentPropertyType, CanvasDrawingElement } from './contracts.js';

const identifier = { type: 'string', minLength: 1, maxLength: 300 } as const;
const svgIdentifier = { ...identifier, pattern: '^[^\\u0000-\\u001f\\u007f]+$' } as const;
const text = { type: 'string', maxLength: 16_000 } as const;
const expectedRevision = { type: 'integer', description: 'Exact current board revision, obtained from a fresh read.' } as const;
const element = { screenId: identifier, handle: identifier };
const property = { type: 'string', enum: ['text', 'boolean'], description: 'Slot type: text is escaped into the element content; boolean shows the element when true by toggling its hidden attribute.' } as const;
const properties = { type: 'object', maxProperties: 64, additionalProperties: property, description: 'Declared data-prop slot types for the component HTML.' } as const;
const props = { type: 'object', maxProperties: 64, additionalProperties: { type: ['string', 'boolean'] }, description: 'Per-instance values for the declared component properties.' } as const;
const component = { componentId: identifier, text, html: text, properties };
const binding = { componentId: identifier, ...element, override: text, props };
const move = {
  type: 'object', additionalProperties: false, required: ['id', 'x', 'y'],
  properties: { id: identifier, x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
} as const;
const items = { type: 'array', maxItems: 100, items: move } as const;

function schema<const T extends Readonly<Record<string, unknown>>, const K extends readonly (keyof T & string)[]>(
  properties: T, required: K,
): { readonly type: 'object'; readonly properties: T & { boardId: typeof identifier }; readonly required: readonly ['boardId', ...K]; readonly additionalProperties: false } {
  return { type: 'object', properties: { boardId: identifier, ...properties }, required: ['boardId', ...required], additionalProperties: false };
}

function write<const T extends Readonly<Record<string, unknown>>, const K extends readonly (keyof T & string)[]>(
  properties: T, required: K,
): ReturnType<typeof schema<T & { expectedRevision: typeof expectedRevision }, readonly ['expectedRevision', ...K]>> {
  return schema({ expectedRevision, ...properties }, ['expectedRevision', ...required]);
}

export const designCommandSchemas = {
  'design.checkpoint.list': schema({}, []),
  'design.checkpoint.diff': schema({ checkpointId: identifier }, ['checkpointId']),
  'design.checkpoint.restore': write({ checkpointId: identifier }, ['checkpointId']),
  'design.flow.link': write({ ...element, hotspotId: identifier, action: { type: 'string', enum: ['navigate', 'back', 'overlay'] }, targetId: identifier }, ['screenId', 'handle', 'hotspotId', 'action']),
  'design.flow.unlink': write({ hotspotId: identifier }, ['hotspotId']),
  'design.flow.setStart': write({ screenId: identifier }, ['screenId']),
  'design.flow.read': schema({}, []),
  'design.screen.elements': schema({ screenId: identifier }, ['screenId']),
  'design.screen.patchElement': write({ ...element, text, style: { type: 'object', additionalProperties: { type: 'string' } } }, ['screenId', 'handle']),
  'design.screen.setViewport': write({ screenId: identifier, width: { type: 'integer', description: 'CSS pixels from 240 to 4096, independent of frame size.' } }, ['screenId', 'width']),
  'design.component.create': write({ ...binding, ...component }, ['componentId', 'text']),
  'design.component.update': write(component, ['componentId', 'text']),
  'design.component.bind': write(binding, ['componentId', 'screenId', 'handle']),
  'design.component.detach': write(element, ['screenId', 'handle']),
  'design.component.setProps': write({ ...element, props }, ['screenId', 'handle', 'props']),
  'design.component.list': schema({}, []),
  'design.token.list': schema({}, []),
  'design.token.set': write({ name: identifier, type: { type: 'string', enum: ['color', 'length', 'number'] }, value: text }, ['name', 'type', 'value']),
  'design.board.arrange': write({ items }, ['items']),
  'design.board.saveLayout': write({ items, drawing: { type: 'array', maxItems: 2_000, items: { type: 'object' } } }, ['items', 'drawing']),
  'design.export.png': write({ screenId: identifier }, []),
  'design.export.pdf': write({ screenId: identifier }, []),
  'design.export.svg': schema({
    boardId: svgIdentifier, screenId: svgIdentifier,
    expectedRevision: { ...expectedRevision, minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 },
  }, ['screenId', 'expectedRevision']),
  'design.markup.capture': write({ screenId: identifier }, ['screenId']),
} as const;

export type DesignCommandId = keyof typeof designCommandSchemas;

type Value<Field> = Field extends { readonly enum: readonly (infer Literal)[] } ? Literal
  : Field extends { readonly type: 'string' } ? string
  : Field extends { readonly type: 'boolean' } ? boolean
  : Field extends { readonly type: 'integer' | 'number' } ? number
  : Field extends typeof items ? readonly BoardArrangement[]
  : Field extends typeof properties ? Readonly<Record<string, CanvasComponentPropertyType>>
  : Field extends typeof props ? Readonly<Record<string, string | boolean>>
  : Field extends { readonly type: 'array' } ? readonly CanvasDrawingElement[]
  : Readonly<Record<string, string>>;

type Properties<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['properties'];
type RequiredKey<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['required'][number];
export type DesignCommandInput<Id extends DesignCommandId> = {
  readonly [Key in keyof Properties<Id> & RequiredKey<Id>]: Value<Properties<Id>[Key]>;
} & {
  readonly [Key in Exclude<keyof Properties<Id>, RequiredKey<Id>>]?: Value<Properties<Id>[Key]>;
};
