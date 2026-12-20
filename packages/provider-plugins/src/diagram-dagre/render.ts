/** Read-only themed SVG: rounded boxes with title/field rows, routed edges with arrowheads and
 * labels, and a pan/zoom viewport with a fit-to-view button. Text always goes in through
 * `textContent`, never markup. */
import type { DiagramNode, DiagramRow, DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { edgeLabelWidth, layoutDiagram, MAX_EDGE_LABEL_CHARS, type DiagramLayout, type DiagramLayoutEdge, type DiagramLayoutNode, type DiagramPoint } from './layout.js';

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** Host theme tokens own every color; the diagram tokens are optional per-host overrides. */
export const DIAGRAM_TOKENS = {
  surface: 'var(--jini-diagram-surface, var(--jini-surface, #ffffff))',
  text: 'var(--jini-diagram-text, var(--jini-text, #171717))',
  muted: 'var(--jini-diagram-muted, var(--jini-muted, #666666))',
  border: 'var(--jini-diagram-border, var(--jini-border, #d9d9d9))',
  accent: 'var(--jini-diagram-accent, var(--jini-accent, #363636))',
  edge: 'var(--jini-diagram-edge, var(--jini-border, #8a8a8a))',
  label: 'var(--jini-diagram-label, var(--jini-surface, #f5f5f5))',
} as const;

const TONE_TOKENS: Readonly<Record<string, string>> = {
  info: 'var(--jini-diagram-info, var(--jini-accent, #363636))',
  success: 'var(--jini-diagram-success, var(--jini-success, #18763b))',
  warning: 'var(--jini-diagram-warning, var(--jini-warning, #845800))',
  danger: 'var(--jini-diagram-danger, var(--jini-danger, #b42318))',
  error: 'var(--jini-diagram-danger, var(--jini-danger, #b42318))',
};

const NODE_PADDING = 12;
const TITLE_SIZE = 13;
const ROW_SIZE = 11;
const MAX_TITLE_CHARS = 44;
const MAX_ROW_CHARS = 52;

export interface DiagramView {
  readonly svg: SVGSVGElement;
  update(spec: DiagramSpec): void;
  fit(): void;
  destroy(): void;
}

type SvgName = keyof SVGElementTagNameMap;

function svgEl<K extends SvgName>({ doc, name, attrs = {} }: {
  doc: Document; name: K; attrs?: Record<string, string | number>;
}): SVGElementTagNameMap[K] {
  const element = doc.createElementNS(SVG_NS, name) as SVGElementTagNameMap[K];
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function clipped({ text, max }: { text: string; max: number }): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

function strokeFor({ tone }: { tone: string | undefined }): string {
  return (tone === undefined ? undefined : TONE_TOKENS[tone]) ?? DIAGRAM_TOKENS.border;
}

function textElement({ doc, text, x, y, size, fill, weight = 400, anchor = 'start', extra = {} }: {
  doc: Document; text: string; x: number; y: number; size: number; fill: string;
  weight?: number; anchor?: 'start' | 'middle' | 'end'; extra?: Record<string, string>;
}): SVGTextElement {
  const element = svgEl({ doc, name: 'text', attrs: {
    x, y, 'font-size': size, fill, 'font-weight': weight, 'text-anchor': anchor,
    'dominant-baseline': 'central', ...extra,
  } });
  element.textContent = text;
  return element;
}

function rowElement({ doc, node, row, y }: { doc: Document; node: DiagramLayoutNode; row: DiagramRow; y: number }): SVGGElement {
  const group = svgEl({ doc, name: 'g', attrs: { class: 'jini-diagram-node-row', 'data-diagram-row-id': row.id } });
  group.append(svgEl({ doc, name: 'line', attrs: {
    x1: node.x + 8, x2: node.x + node.width - 8, y1: y - 10, y2: y - 10,
    stroke: DIAGRAM_TOKENS.border, 'stroke-opacity': 0.45, 'stroke-dasharray': '2 3',
  } }));
  const label = clipped({ text: row.label, max: MAX_ROW_CHARS });
  group.append(textElement({ doc, text: label, x: node.x + NODE_PADDING, y, size: ROW_SIZE, fill: DIAGRAM_TOKENS.text }));
  const labelEnd = node.x + NODE_PADDING + [...label].length * 6.2;
  if (row.detail !== undefined) {
    group.append(textElement({ doc, text: clipped({ text: row.detail, max: 28 }), x: labelEnd + 8, y, size: ROW_SIZE - 1, fill: DIAGRAM_TOKENS.muted }));
  }
  if (row.badge !== undefined) {
    group.append(textElement({ doc, text: row.badge, x: node.x + node.width - NODE_PADDING, y, size: ROW_SIZE - 1, fill: DIAGRAM_TOKENS.muted, anchor: 'end' }));
  }
  return group;
}

function nodeElement({ doc, node, source }: { doc: Document; node: DiagramLayoutNode; source: DiagramNode }): SVGGElement {
  const group = svgEl({ doc, name: 'g', attrs: {
    class: 'jini-diagram-node', 'data-diagram-node-id': node.id,
    ...(source.tone === undefined ? {} : { 'data-diagram-tone': source.tone }),
  } });
  group.append(svgEl({ doc, name: 'rect', attrs: {
    x: node.x, y: node.y, width: node.width, height: node.height, rx: 10,
    fill: DIAGRAM_TOKENS.surface, stroke: strokeFor({ tone: source.tone }), 'stroke-width': 1.2,
  } }));
  group.append(textElement({ doc, text: clipped({ text: source.title, max: MAX_TITLE_CHARS }), x: node.x + NODE_PADDING, y: node.titleY, size: TITLE_SIZE, fill: DIAGRAM_TOKENS.text, weight: 600 }));
  if (source.subtitle !== undefined && node.subtitleY !== undefined) {
    group.append(textElement({ doc, text: clipped({ text: source.subtitle, max: MAX_ROW_CHARS }), x: node.x + NODE_PADDING, y: node.subtitleY, size: ROW_SIZE, fill: DIAGRAM_TOKENS.muted }));
  }
  for (const row of source.rows ?? []) {
    const anchor = node.rows.find(({ id }) => id === row.id);
    if (anchor) group.append(rowElement({ doc, node, row, y: anchor.y }));
  }
  return group;
}

/** Rounded orthogonal path: straight runs joined by short quadratic corners. */
export function roundedPath({ points, radius = 8 }: { points: readonly DiagramPoint[]; radius?: number }, _options: Record<string, never> = {}): string {
  if (points.length === 0) return '';
  const commands = [`M ${points[0]!.x} ${points[0]!.y}`];
  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1]!; const corner = points[index]!; const next = points[index + 1]!;
    const entry = toward({ from: corner, to: previous, distance: radius });
    const exit = toward({ from: corner, to: next, distance: radius });
    commands.push(`L ${entry.x} ${entry.y}`, `Q ${corner.x} ${corner.y} ${exit.x} ${exit.y}`);
  }
  const last = points[points.length - 1]!;
  commands.push(`L ${last.x} ${last.y}`);
  return commands.join(' ');
}

function toward({ from, to, distance }: { from: DiagramPoint; to: DiagramPoint; distance: number }): DiagramPoint {
  const dx = to.x - from.x; const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return from;
  const step = Math.min(distance, length / 2);
  return { x: from.x + (dx / length) * step, y: from.y + (dy / length) * step };
}

function arrowHead({ doc, at, from, fill }: { doc: Document; at: DiagramPoint; from: DiagramPoint; fill: string }): SVGPathElement {
  const angle = Math.atan2(at.y - from.y, at.x - from.x);
  const size = 8; const spread = Math.PI / 7;
  const wing = (offset: number): DiagramPoint => ({ x: at.x - size * Math.cos(angle + offset), y: at.y - size * Math.sin(angle + offset) });
  const left = wing(-spread); const right = wing(spread);
  return svgEl({ doc, name: 'path', attrs: {
    class: 'jini-diagram-arrow', fill,
    d: `M ${at.x} ${at.y} L ${left.x} ${left.y} L ${right.x} ${right.y} Z`,
  } });
}

function edgeLabel({ doc, edge }: { doc: Document; edge: DiagramLayoutEdge }): SVGGElement | undefined {
  if (edge.label === undefined) return undefined;
  const group = svgEl({ doc, name: 'g', attrs: { class: 'jini-diagram-edge-label' } });
  const text = clipped({ text: edge.label, max: MAX_EDGE_LABEL_CHARS });
  const width = edgeLabelWidth(text);
  group.append(svgEl({ doc, name: 'rect', attrs: {
    x: edge.labelPoint.x - width / 2, y: edge.labelPoint.y - 9, width, height: 18, rx: 4,
    fill: DIAGRAM_TOKENS.label, stroke: DIAGRAM_TOKENS.border, 'stroke-opacity': 0.6,
  } }));
  group.append(textElement({ doc, text, x: edge.labelPoint.x, y: edge.labelPoint.y, size: 10, fill: DIAGRAM_TOKENS.muted, anchor: 'middle' }));
  return group;
}

function edgeElement({ doc, edge }: { doc: Document; edge: DiagramLayoutEdge }): SVGGElement {
  const group = svgEl({ doc, name: 'g', attrs: { class: 'jini-diagram-edge', 'data-diagram-edge-id': edge.id, 'data-diagram-from': edge.from, 'data-diagram-to': edge.to } });
  group.append(svgEl({ doc, name: 'path', attrs: {
    class: 'jini-diagram-edge-line', d: roundedPath({ points: edge.points }),
    fill: 'none', stroke: DIAGRAM_TOKENS.edge, 'stroke-width': 1.4,
    ...(edge.style === 'dashed' ? { 'stroke-dasharray': '6 4' } : {}),
  } }));
  const last = edge.points[edge.points.length - 1]!;
  if (edge.arrow === 'end' || edge.arrow === 'both') group.append(arrowHead({ doc, at: last, from: edge.points[edge.points.length - 2] ?? last, fill: DIAGRAM_TOKENS.edge }));
  if (edge.arrow === 'both') {
    const first = edge.points[0]!;
    group.append(arrowHead({ doc, at: first, from: edge.points[1] ?? first, fill: DIAGRAM_TOKENS.edge }));
  }
  const label = edgeLabel({ doc, edge });
  if (label) group.append(label);
  return group;
}

function summaryOf({ spec }: { spec: DiagramSpec }): string {
  const titles = spec.nodes.slice(0, 6).map(({ title }) => title).join(', ');
  const more = spec.nodes.length > 6 ? `, and ${spec.nodes.length - 6} more` : '';
  return `Diagram: ${titles}${more}. ${spec.edges.length} connection${spec.edges.length === 1 ? '' : 's'}.`;
}

interface Viewport { x: number; y: number; scale: number }

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

function clampScale({ value }: { value: number }): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

/** Convert through the root SVG, so letterboxing and CSS transforms apply to both gestures. */
function pointerInViewBox({ event, svg }: { event: { clientX: number; clientY: number }; svg: SVGSVGElement }): DiagramPoint {
  const matrix = svg.isConnected ? svg.getScreenCTM?.() : null;
  // SVGMatrix.inverse can throw for a singular transform, such as a CSS scale of zero.
  if (matrix && matrix.a * matrix.d !== matrix.b * matrix.c) {
    const pointer = svg.createSVGPoint();
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    const { x, y } = pointer.matrixTransform(matrix.inverse());
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  // One SVG unit per CSS pixel unless the element is actually laid out, so pointer math works in tests too.
  const rect = svg.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function zoomViewport({ viewport, pointer, deltaY }: { viewport: Viewport; pointer: DiagramPoint; deltaY: number }): Viewport {
  const scale = clampScale({ value: viewport.scale * Math.exp(-deltaY * 0.001) });
  const ratio = scale / viewport.scale;
  return { scale, x: pointer.x - (pointer.x - viewport.x) * ratio, y: pointer.y - (pointer.y - viewport.y) * ratio };
}

/** Wheel zoom around the pointer and drag-to-pan; nothing mutates the diagram itself. */
function createViewportControls({ svg, viewport }: { svg: SVGSVGElement; viewport: { current: Viewport } }): { apply(): void; destroy(): void } {
  const group = svg.querySelector<SVGGElement>('.jini-diagram-viewport')!;
  let drag: { start: DiagramPoint; origin: Viewport } | undefined;
  const apply = (): void => group.setAttribute('transform', `translate(${viewport.current.x} ${viewport.current.y}) scale(${viewport.current.scale})`);
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    viewport.current = zoomViewport({ viewport: viewport.current, pointer: pointerInViewBox({ event, svg }), deltaY: event.deltaY });
    apply();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    drag = { start: pointerInViewBox({ event, svg }), origin: viewport.current };
    (svg as SVGSVGElement & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!drag) return;
    const current = pointerInViewBox({ event, svg });
    viewport.current = {
      ...drag.origin,
      x: drag.origin.x + current.x - drag.start.x,
      y: drag.origin.y + current.y - drag.start.y,
    };
    apply();
  };
  const onPointerUp = (event: PointerEvent): void => {
    drag = undefined;
    (svg as SVGSVGElement & { releasePointerCapture?: (id: number) => void }).releasePointerCapture?.(event.pointerId);
  };
  svg.addEventListener('wheel', onWheel, { passive: false });
  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerUp);
  svg.addEventListener('pointercancel', onPointerUp);
  apply();
  return {
    apply,
    destroy() {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('pointerdown', onPointerDown);
      svg.removeEventListener('pointermove', onPointerMove);
      svg.removeEventListener('pointerup', onPointerUp);
      svg.removeEventListener('pointercancel', onPointerUp);
    },
  };
}

/** Build the figure (toolbar + svg) inside `element` and return its update/fit/destroy lifecycle. */
export function createDiagramView({ element, spec }: { element: HTMLElement; spec: DiagramSpec }): DiagramView {
  const doc = element.ownerDocument;
  const figure = doc.createElement('figure'); figure.className = 'jini-diagram';
  const toolbar = doc.createElement('div'); toolbar.className = 'jini-diagram-toolbar';
  const fitButton = doc.createElement('button');
  fitButton.type = 'button'; fitButton.className = 'jini-diagram-fit'; fitButton.textContent = 'Fit to view'; fitButton.setAttribute('aria-label', 'Fit diagram to view');
  toolbar.append(fitButton);
  const caption = doc.createElement('figcaption'); caption.className = 'jini-diagram-caption';
  const svg = svgEl({ doc, name: 'svg', attrs: { class: 'jini-diagram-svg', role: 'img', 'aria-label': 'Diagram', focusable: 'false' } });
  const viewportGroup = svgEl({ doc, name: 'g', attrs: { class: 'jini-diagram-viewport' } });
  svg.append(viewportGroup);
  figure.append(caption, toolbar, svg);
  element.replaceChildren(figure);

  const viewport = { current: { x: 0, y: 0, scale: 1 } as Viewport, layout: layoutDiagram({ spec }) };
  const controls = createViewportControls({ svg, viewport });
  const fit = (): void => { viewport.current = { x: 0, y: 0, scale: 1 }; controls.apply(); };
  fitButton.addEventListener('click', fit);

  function draw(next: DiagramSpec, layout: DiagramLayout): void {
    viewport.layout = layout;
    svg.setAttribute('viewBox', `0 0 ${viewport.layout.width} ${viewport.layout.height}`);
    const label = summaryOf({ spec: next });
    svg.setAttribute('aria-label', label); caption.textContent = label;
    const sources = new Map(next.nodes.map((node) => [node.id, node]));
    const drawing = doc.createDocumentFragment();
    for (const edge of layout.edges) drawing.append(edgeElement({ doc, edge }));
    for (const node of layout.nodes) drawing.append(nodeElement({ doc, node, source: sources.get(node.id)! }));
    viewportGroup.replaceChildren(drawing);
    fit();
  }
  draw(spec, viewport.layout);
  return {
    svg,
    update(next) { draw(next, layoutDiagram({ spec: next })); },
    fit,
    destroy() {
      fitButton.removeEventListener('click', fit);
      controls.destroy();
      element.replaceChildren();
    },
  };
}
