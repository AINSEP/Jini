import type { BoardArrangement } from './commands/board.js';
import type { CanvasComponentPropertyType, CanvasConstraintAxis, CanvasConstraints, CanvasDrawingElement, CanvasFlowTransition, CanvasGrid, CanvasGuide, CanvasLayoutChild, CanvasLayoutContainer, CanvasVariantKey } from './contracts.js';

const identifier = { type: 'string', minLength: 1, maxLength: 300 } as const;
const svgIdentifier = { ...identifier, pattern: '^[^\\u0000-\\u001f\\u007f]+$' } as const;
const text = { type: 'string', maxLength: 16_000 } as const;
const expectedRevision = { type: 'integer', description: 'Exact current board revision, obtained from a fresh read.' } as const;
const guideId = { ...identifier, pattern: '^[^\\u0000-\\u001f\\u007f]+$' } as const;
const guideRevision = { ...expectedRevision, minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 } as const;
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', minLength: 7, maxLength: 7 } as const;
const pixels = { type: 'integer', minimum: 0, maximum: 9999 } as const;
const appearance = { id: guideId, color, visible: { type: 'boolean' } } as const;
const grids = { type: 'array', maxItems: 8, items: { oneOf: [
  { type: 'object', additionalProperties: false, required: ['id', 'kind', 'count', 'margin', 'gutter'], properties: {
    ...appearance, kind: { type: 'string', enum: ['columns', 'rows'] },
    count: { ...pixels, minimum: 1, maximum: 64 }, margin: pixels, gutter: pixels,
  } },
  { type: 'object', additionalProperties: false, required: ['id', 'kind', 'step'], properties: {
    ...appearance, kind: { type: 'string', enum: ['square'] }, step: { ...pixels, minimum: 1 },
  } },
] } } as const;
const guides = { type: 'array', maxItems: 200, items: {
  type: 'object', additionalProperties: false, required: ['id', 'axis', 'position'], properties: {
    id: guideId, color, axis: { type: 'string', enum: ['x', 'y'] },
    position: { type: 'number', minimum: -100000, maximum: 100000 },
  },
} } as const;
const element = { screenId: identifier, handle: identifier };
const property = { type: 'string', enum: ['text', 'boolean', 'swap'], description: 'Slot type: text is escaped into the element content; boolean shows the element when true by toggling its hidden attribute; swap inserts the base defaults of a board-local component.' } as const;
const properties = { type: 'object', maxProperties: 64, propertyNames: guideId, additionalProperties: property, description: 'Declared data-prop slot types for the component HTML.' } as const;
const props = { type: 'object', minProperties: 1, maxProperties: 64, propertyNames: guideId, additionalProperties: { type: ['string', 'boolean'], maxLength: 16_000 }, description: 'Per-instance values for the declared component properties.' } as const;
const names = { type: 'array', items: guideId, minItems: 1, maxItems: 64, uniqueItems: true } as const;
const variantKey = { type: 'object', minProperties: 1, maxProperties: 4, propertyNames: guideId, additionalProperties: guideId } as const;
const variantSelection = { oneOf: [variantKey, { type: 'null' }] } as const;
const variantAddress = { boardId: guideId, expectedRevision: guideRevision, componentId: guideId };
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

const flowId = { ...identifier, pattern: '^[^\\u0000-\\u001f\\u007f]*$' } as const;
const trigger = { type: 'string', enum: ['click', 'hover', 'after-delay'], default: 'click' } as const;
const delayMs = { type: 'integer', minimum: 100, maximum: 60000 } as const;
const motion = {
  durationMs: { type: 'integer', minimum: 1, maximum: 2000 },
  easing: { type: 'string', enum: ['linear', 'ease-in', 'ease-out', 'ease-in-out'] },
} as const;
const transition = {
  type: 'object', default: { kind: 'instant' },
  oneOf: [
    {
      type: 'object', additionalProperties: false, required: ['kind'],
      properties: { kind: { const: 'instant' } },
    },
    {
      type: 'object', additionalProperties: false, required: ['kind', 'durationMs', 'easing'],
      properties: { kind: { enum: ['dissolve', 'smart'] }, ...motion },
    },
    {
      type: 'object', additionalProperties: false, required: ['kind', 'durationMs', 'easing', 'direction'],
      properties: { kind: { enum: ['slide', 'push'] }, ...motion, direction: { enum: ['left', 'right', 'up', 'down'] } },
    },
  ],
} as const;

const flowLink = {
  ...write({
    boardId: flowId, screenId: flowId, handle: flowId, hotspotId: flowId, targetId: flowId,
    expectedRevision: { ...expectedRevision, minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 },
    action: { type: 'string', enum: ['navigate', 'back', 'overlay'] }, trigger, delayMs, transition,
  }, ['screenId', 'handle', 'hotspotId', 'action']),
  allOf: [
    { if: { properties: { action: { const: 'back' } } }, then: { not: { required: ['targetId'] } }, else: { required: ['targetId'] } },
    {
      if: { required: ['trigger'], properties: { trigger: { const: 'after-delay' } } },
      then: { required: ['delayMs'] }, else: { not: { required: ['delayMs'] } },
    },
  ],
} as const;

const layoutAddress = { boardId: guideId, screenId: guideId, handle: guideId };
const trackCount = { ...pixels, minimum: 1, maximum: 24 } as const;
const layoutSpacing = {
  gap: { ...pixels, default: 0 }, padding: { ...pixels, default: 0 },
  align: { enum: ['start', 'center', 'end', 'stretch'], default: 'stretch' },
  justify: { enum: ['start', 'center', 'end', 'space-between'], default: 'start' },
} as const;
const layoutContainer = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { const: 'none' } } },
  { type: 'object', additionalProperties: false, required: ['mode'], properties: {
    mode: { const: 'stack' }, direction: { enum: ['row', 'column'], default: 'row' },
    wrap: { type: 'boolean', default: false }, ...layoutSpacing,
  } },
  { type: 'object', additionalProperties: false, required: ['mode', 'columns'], properties: {
    mode: { const: 'grid' }, columns: trackCount, rows: trackCount, ...layoutSpacing,
  } },
] } as const;
const layoutChild = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['sizing'], properties: { sizing: { enum: ['hug', 'fill'] } } },
  { type: 'object', additionalProperties: false, required: ['sizing', 'width', 'height'], properties: {
    sizing: { const: 'fixed' }, width: pixels, height: pixels,
  } },
] } as const;

const screenPosition = {
  x: { type: 'number', minimum: -100000, maximum: 100000 },
  y: { type: 'number', minimum: -100000, maximum: 100000 },
} as const;
const percentage = { type: 'number', minimum: 0, maximum: 100 } as const;
const constraintAxis = { oneOf: [
  schemaOption({ pin: { enum: ['start', 'end'] }, offset: screenPosition.x }),
  schemaOption({ pin: { const: 'center' } }),
  schemaOption({ pin: { const: 'stretch' }, start: pixels, end: pixels }),
  schemaOption({ pin: { const: 'scale' }, start: percentage, end: percentage }),
], description: 'Scale requires the sum of start and end percentages to be less than 100.' } as const;

function schemaOption<const T extends Readonly<Record<string, unknown>>>(properties: T) {
  return { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } as const;
}

const constraintPosition = { type: 'string', enum: ['static', 'relative', 'absolute'] } as const;
const positionPair = { dependentRequired: { x: ['y'], y: ['x'] } } as const;
const screenRevision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const screenWrite = { boardId: guideId, expectedRevision: guideRevision, ...screenPosition };

export const designCommandSchemas = {
  'design.checkpoint.list': schema({}, []),
  'design.checkpoint.diff': schema({ checkpointId: identifier }, ['checkpointId']),
  'design.checkpoint.restore': write({ checkpointId: identifier }, ['checkpointId']),
  'design.flow.link': flowLink,
  'design.flow.unlink': write({ hotspotId: identifier }, ['hotspotId']),
  'design.flow.setStart': write({ screenId: identifier }, ['screenId']),
  'design.flow.read': schema({}, []),
  'design.screen.create': {
    ...schema({
      ...screenWrite, title: text, frame: { type: 'string', enum: ['phone', 'tablet', 'desktop'] },
      html: text, css: text, viewportWidth: { type: 'integer', minimum: 240, maximum: 4096 },
    }, ['expectedRevision', 'title', 'frame', 'html']),
    ...positionPair,
  },
  'design.screen.duplicate': {
    ...schema({
      ...screenWrite, screenId: guideId, screenRevision,
      title: text, links: { type: 'string', enum: ['none', 'copy', 'self'], default: 'none' },
    }, ['expectedRevision', 'screenId', 'screenRevision']),
    ...positionPair,
  },
  'design.screen.explore': schema({
    boardId: guideId, expectedRevision: guideRevision, screenId: guideId,
    screenRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    count: { type: 'integer', minimum: 1, maximum: 6 },
    links: { type: 'string', enum: ['none', 'copy', 'self'], default: 'none' },
  }, ['expectedRevision', 'screenId', 'screenRevision', 'count']),
  'design.screen.remove': write({ boardId: guideId, expectedRevision: guideRevision, screenId: guideId, screenRevision }, ['screenId', 'screenRevision']),
  'design.screen.elements': schema({ screenId: identifier }, ['screenId']),
  'design.screen.lint': schema({ boardId: guideId, screenId: guideId }, []),
  'design.screen.inspect': schema({ boardId: guideId, screenId: guideId, handle: guideId }, ['screenId', 'handle']),
  'design.screen.layout': schema(layoutAddress, ['screenId']),
  'design.screen.setLayout': {
    ...schema({ ...layoutAddress, expectedRevision: guideRevision, container: layoutContainer, child: layoutChild },
      ['screenId', 'handle', 'expectedRevision']),
    anyOf: [{ required: ['container'] }, { required: ['child'] }],
  },
  'design.screen.setConstraints': {
    ...schema({ ...layoutAddress, expectedRevision: guideRevision, position: constraintPosition,
      horizontal: constraintAxis, vertical: constraintAxis }, ['screenId', 'handle', 'expectedRevision', 'position']),
    if: { properties: { position: { const: 'absolute' } } },
    then: { required: ['horizontal', 'vertical'] },
    else: { not: { anyOf: [{ required: ['horizontal'] }, { required: ['vertical'] }] } },
  },
  'design.screen.patchElement': write({ ...element, text, style: { type: 'object', additionalProperties: { type: 'string' } } }, ['screenId', 'handle']),
  'design.screen.moveElement': write({
    ...element, targetHandle: identifier, position: { type: 'string', enum: ['before', 'after', 'inside'] },
  }, ['screenId', 'handle', 'targetHandle', 'position']),
  'design.screen.setViewport': write({ screenId: identifier, width: { type: 'integer', description: 'CSS pixels from 240 to 4096, independent of frame size.' } }, ['screenId', 'width']),
  'design.screen.setGrid': schema({ boardId: guideId, screenId: guideId, expectedRevision: guideRevision, grids }, ['screenId', 'expectedRevision', 'grids']),
  'design.screen.setGuides': schema({ boardId: guideId, screenId: guideId, expectedRevision: guideRevision, guides }, ['screenId', 'expectedRevision', 'guides']),
  'design.component.create': write({ ...binding, ...component }, ['componentId', 'text']),
  'design.component.update': write(component, ['componentId', 'text']),
  'design.component.bind': write(binding, ['componentId', 'screenId', 'handle']),
  'design.component.detach': write(element, ['screenId', 'handle']),
  'design.component.setProps': write({ ...element, props }, ['screenId', 'handle', 'props']),
  'design.component.resetProps': schema({ boardId: guideId, expectedRevision: guideRevision, screenId: guideId, handle: guideId, names }, ['expectedRevision', 'screenId', 'handle', 'names']),
  'design.component.addVariant': schema({ ...variantAddress, key: variantKey, html: text }, ['expectedRevision', 'componentId', 'key', 'html']),
  'design.component.removeVariant': schema({ ...variantAddress, key: variantKey }, ['expectedRevision', 'componentId', 'key']),
  'design.component.setVariant': schema({ boardId: guideId, expectedRevision: guideRevision, screenId: guideId, handle: guideId, key: variantSelection }, ['expectedRevision', 'screenId', 'handle', 'key']),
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
  : Field extends typeof layoutContainer ? CanvasLayoutContainer
  : Field extends typeof layoutChild ? CanvasLayoutChild
  : Field extends typeof constraintAxis ? CanvasConstraintAxis
  : Field extends typeof transition ? CanvasFlowTransition
  : Field extends typeof grids ? readonly CanvasGrid[]
  : Field extends typeof guides ? readonly CanvasGuide[]
  : Field extends typeof variantSelection ? CanvasVariantKey | null
  : Field extends typeof variantKey ? CanvasVariantKey
  : Field extends typeof names ? readonly string[]
  : Field extends typeof items ? readonly BoardArrangement[]
  : Field extends typeof properties ? Readonly<Record<string, CanvasComponentPropertyType>>
  : Field extends typeof props ? Readonly<Record<string, string | boolean>>
  : Field extends { readonly type: 'array' } ? readonly CanvasDrawingElement[]
  : Readonly<Record<string, string>>;

type Properties<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['properties'];
type RequiredKey<Id extends DesignCommandId> = (typeof designCommandSchemas)[Id]['required'][number];
type SchemaInput<Id extends DesignCommandId> = {
  readonly [Key in keyof Properties<Id> & RequiredKey<Id>]: Value<Properties<Id>[Key]>;
} & {
  readonly [Key in Exclude<keyof Properties<Id>, RequiredKey<Id>>]?: Value<Properties<Id>[Key]>;
};

export type DesignCommandInput<Id extends DesignCommandId> = SchemaInput<Id> & (
  Id extends 'design.screen.setLayout'
    ? { readonly container: CanvasLayoutContainer } | { readonly child: CanvasLayoutChild }
    : Id extends 'design.screen.setConstraints' ? CanvasConstraints
      : unknown
);
