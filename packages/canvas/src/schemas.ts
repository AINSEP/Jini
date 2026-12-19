import type { BoardArrangement } from './commands/board.js';
import type { CanvasComponentPropertyType, CanvasDrawingElement, CanvasGrid, CanvasGuide } from './contracts.js';

const identifier = { type: 'string', minLength: 1, maxLength: 300 } as const;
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
const offset = { type: 'string', maxLength: 32, description: 'CSS length such as 16px, 2rem or 10%.' } as const;
const dimension = (description: string) => ({ type: 'number', minimum: 0, maximum: 9_999, description }) as const;
const point = { x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } as const;
const grid = {
  type: 'object', additionalProperties: false, required: ['id', 'kind', 'count', 'gutter', 'margin'],
  properties: {
    id: identifier,
    kind: { type: 'string', enum: ['columns', 'rows', 'grid'] },
    count: { type: 'integer', description: 'Number of columns or rows, from 1 to 64.' },
    gutter: { type: 'number', description: 'Space between tracks in CSS pixels.' },
    margin: { type: 'number', description: 'Outer margin in CSS pixels.' },
    offset: { type: 'number', description: 'Pattern offset in CSS pixels.' },
    visible: { type: 'boolean' },
    color: { type: 'string', description: 'Hexadecimal CSS color.' },
  },
} as const;
const grids = { type: 'array', maxItems: 8, items: grid } as const;
const guide = {
  type: 'object', additionalProperties: false, required: ['id', 'axis', 'position'],
  properties: {
    id: identifier,
    axis: { type: 'string', enum: ['x', 'y'] },
    position: { type: 'number', description: 'Screen CSS pixel offset from the top or left edge.' },
    color: { type: 'string', description: 'Hexadecimal CSS color.' },
  },
} as const;
const guides = { type: 'array', maxItems: 200, items: guide } as const;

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
  'design.markup.capture': write({ screenId: identifier }, ['screenId']),
  'design.screen.inspect': schema(element, ['screenId', 'handle']),
  'design.screen.setLayout': write({
    ...element,
    mode: { type: 'string', enum: ['stack', 'grid', 'none'], description: 'stack is flex, grid uses tracks, none clears container layout.' },
    direction: { type: 'string', enum: ['row', 'column', 'row-reverse', 'column-reverse'] },
    gap: dimension('Gap between children in CSS pixels.'),
    padding: dimension('Uniform padding in CSS pixels.'),
    paddingTop: dimension('Top padding in CSS pixels.'),
    paddingRight: dimension('Right padding in CSS pixels.'),
    paddingBottom: dimension('Bottom padding in CSS pixels.'),
    paddingLeft: dimension('Left padding in CSS pixels.'),
    align: { type: 'string', enum: ['start', 'center', 'end', 'stretch', 'baseline'] },
    justify: { type: 'string', enum: ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'] },
    wrap: { type: 'boolean', description: 'Wrap flex children onto new lines.' },
    columns: { type: 'integer', minimum: 1, maximum: 24, description: 'Equal grid columns as repeat(n, 1fr).' },
    rows: { type: 'integer', minimum: 1, maximum: 24, description: 'Equal grid rows as repeat(n, 1fr).' },
    sizing: { type: 'string', enum: ['hug', 'fill', 'fixed'], description: 'Child sizing: hug content, fill the parent, or fixed width and height.' },
    width: dimension('Fixed width in CSS pixels.'),
    height: dimension('Fixed height in CSS pixels.'),
  }, ['screenId', 'handle', 'mode']),
  'design.screen.setConstraints': write({
    ...element,
    position: { type: 'string', enum: ['absolute', 'relative', 'static'], description: 'Defaults to absolute.' },
    horizontal: { type: 'string', enum: ['left', 'right', 'center', 'stretch', 'scale'] },
    vertical: { type: 'string', enum: ['top', 'bottom', 'center', 'stretch', 'scale'] },
    left: offset, right: offset, top: offset, bottom: offset,
  }, ['screenId', 'handle']),
  'design.screen.layout': schema({ screenId: identifier, handle: identifier }, ['screenId']),
  'design.screen.create': write({ html: text, css: text, title: text, viewportWidth: { type: 'integer', description: 'CSS pixels from 240 to 4096.' }, ...point }, ['html', 'x', 'y']),
  'design.screen.duplicate': write({ screenId: identifier, title: text, ...point, retargetHotspots: { type: 'boolean' } }, ['screenId']),
  'design.screen.remove': write({ screenId: identifier }, ['screenId']),
  'design.screen.explore': write({ screenId: identifier, count: { type: 'integer', minimum: 1, maximum: 6 } }, ['screenId', 'count']),
  'design.screen.setGrid': write({ screenId: identifier, grids }, ['screenId', 'grids']),
  'design.screen.setGuides': write({ screenId: identifier, guides }, ['screenId', 'guides']),
  'design.export.svg': write({ screenId: identifier }, []),
  'design.vector.create': write({
    itemId: identifier, d: text, fillRule: { type: 'string', enum: ['nonzero', 'evenodd'] },
    fill: text, stroke: text,
    x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' },
  }, ['itemId', 'd', 'x', 'y', 'width', 'height']),
  'design.vector.boolean': write({
    itemIds: { type: 'array', minItems: 2, maxItems: 8, items: identifier },
    operation: { type: 'string', enum: ['union', 'subtract', 'intersect', 'exclude'] },
    itemId: identifier, fill: text, stroke: text,
  }, ['itemIds', 'operation', 'itemId']),
  'design.screen.lint': schema({ screenId: identifier }, []),
} as const;

export type DesignCommandId = keyof typeof designCommandSchemas;

type Value<Field> = Field extends { readonly enum: readonly (infer Literal)[] } ? Literal
  : Field extends { readonly type: 'string' } ? string
  : Field extends { readonly type: 'boolean' } ? boolean
  : Field extends { readonly type: 'integer' | 'number' } ? number
  : Field extends typeof items ? readonly BoardArrangement[]
  : Field extends typeof properties ? Readonly<Record<string, CanvasComponentPropertyType>>
  : Field extends typeof props ? Readonly<Record<string, string | boolean>>
  : Field extends typeof grids ? readonly CanvasGrid[]
  : Field extends typeof guides ? readonly CanvasGuide[]
  : Field extends { readonly type: 'array'; readonly items: { readonly type: 'string' } } ? readonly string[]
  : Field extends { readonly type: 'array' } ? readonly CanvasDrawingElement[]
  : Readonly<Record<string, string>>;

type Properties<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['properties'];
type RequiredKey<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['required'][number];
export type DesignCommandInput<Id extends DesignCommandId> = {
  readonly [Key in keyof Properties<Id> & RequiredKey<Id>]: Value<Properties<Id>[Key]>;
} & {
  readonly [Key in Exclude<keyof Properties<Id>, RequiredKey<Id>>]?: Value<Properties<Id>[Key]>;
};
