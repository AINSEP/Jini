import type { BoardArrangement } from './commands/board.js';
import type { CanvasDrawingElement } from './contracts.js';

const identifier = { type: 'string', minLength: 1, maxLength: 300 } as const;
const text = { type: 'string', maxLength: 16_000 } as const;
const expectedRevision = { type: 'integer', description: 'Exact current board revision, obtained from a fresh read.' } as const;
const element = { screenId: identifier, handle: identifier };
const component = { componentId: identifier, text };
const binding = { componentId: identifier, ...element, override: text };
const move = {
  type: 'object', additionalProperties: false, required: ['id', 'x', 'y'],
  properties: { id: identifier, x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
} as const;
const items = { type: 'array', maxItems: 100, items: move } as const;
const point = { x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } as const;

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
  'design.screen.create': write({ html: text, css: text, title: text, viewportWidth: { type: 'integer', description: 'CSS pixels from 240 to 4096.' }, ...point }, ['html', 'x', 'y']),
  'design.screen.duplicate': write({ screenId: identifier, title: text, ...point, retargetHotspots: { type: 'boolean' } }, ['screenId']),
  'design.screen.remove': write({ screenId: identifier }, ['screenId']),
  'design.screen.explore': write({ screenId: identifier, count: { type: 'integer', minimum: 1, maximum: 6 } }, ['screenId', 'count']),
  'design.component.create': write({ ...binding, ...component }, ['componentId', 'text']),
  'design.component.update': write(component, ['componentId', 'text']),
  'design.component.bind': write(binding, ['componentId', 'screenId', 'handle']),
  'design.component.detach': write(element, ['screenId', 'handle']),
  'design.component.list': schema({}, []),
  'design.token.list': schema({}, []),
  'design.token.set': write({ name: identifier, type: { type: 'string', enum: ['color', 'length', 'number'] }, value: text }, ['name', 'type', 'value']),
  'design.board.arrange': write({ items }, ['items']),
  'design.board.saveLayout': write({ items, drawing: { type: 'array', maxItems: 2_000, items: { type: 'object' } } }, ['items', 'drawing']),
  'design.export.png': write({ screenId: identifier }, []),
  'design.export.pdf': write({ screenId: identifier }, []),
  'design.markup.capture': write({ screenId: identifier }, ['screenId']),
} as const;

export type DesignCommandId = keyof typeof designCommandSchemas;

type Value<Field> = Field extends { readonly enum: readonly (infer Literal)[] } ? Literal
  : Field extends { readonly type: 'string' } ? string
  : Field extends { readonly type: 'boolean' } ? boolean
  : Field extends { readonly type: 'integer' | 'number' } ? number
  : Field extends typeof items ? readonly BoardArrangement[]
  : Field extends { readonly type: 'array' } ? readonly CanvasDrawingElement[]
  : Readonly<Record<string, string>>;

type Properties<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['properties'];
type RequiredKey<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['required'][number];
export type DesignCommandInput<Id extends DesignCommandId> = {
  readonly [Key in keyof Properties<Id> & RequiredKey<Id>]: Value<Properties<Id>[Key]>;
} & {
  readonly [Key in Exclude<keyof Properties<Id>, RequiredKey<Id>>]?: Value<Properties<Id>[Key]>;
};
