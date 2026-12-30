import type { ChartData, ChartType, DeckTheme, SlideContent } from '../../slides.js';
import { drawnChartType, pieSlices, valueScale } from '../chart-layout.js';
import { readField, type TextField } from '../typed-text.js';

export const slideWidth = 1280;
export const slideHeight = 720;

export const themes = {
  paper: { label: 'Paper', background: '#F8F7F2', ink: '#18201E', secondary: '#445451', accent: '#276B5E', line: '#B9CDC4' },
  midnight: { label: 'Midnight', background: '#14243A', ink: '#F5F8FF', secondary: '#C0CEE3', accent: '#88B8FF', line: '#425C80' },
  fern: { label: 'Fern', background: '#EAF2E7', ink: '#172C21', secondary: '#43594A', accent: '#336545', line: '#A8C3AD' },
  terracotta: { label: 'Terracotta', background: '#FAEEE6', ink: '#40251E', secondary: '#6A4840', accent: '#A6402D', line: '#DAB2A6' },
} satisfies Record<DeckTheme, { label: string; background: string; ink: string; secondary: string; accent: string; line: string }>;

export const layoutLabels = { title: 'Title', bullets: 'Bullets', image: 'Image', 'two-column': 'Two columns', chart: 'Sheet chart', html: 'Designed HTML' } as const;
export const slideFont = 'Arial';
export type SlideAsset = { chart?: ChartData; image?: HTMLImageElement };
type Theme = (typeof themes)[DeckTheme];
type Box = { x: number; y: number; w: number; h: number };
type TextStyle = { color: string; size: number; bold?: boolean; align?: 'left' | 'center' | 'right' };
type Graphic = Box & ({ type: 'rect'; color: string; alpha?: number } | { type: 'image'; image: HTMLImageElement }
  | { type: 'line'; color: string; rising: boolean } | { type: 'wedge'; color: string; alpha: number; from: number; to: number }
  | ({ type: 'text'; line: string } & TextStyle));
type Scene = { background: string; graphics: Graphic[]; context: CanvasRenderingContext2D };
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

function setFont(context: CanvasRenderingContext2D, style: TextStyle) {
  context.font = `${style.bold ? 'bold ' : ''}${style.size}px ${slideFont}`;
}

function splitWord(word: string, width: number, measure: (text: string) => number) {
  const pieces: string[] = [];
  let piece = '';
  for (const char of word) {
    if (piece && measure(piece + char) > width) { pieces.push(piece); piece = ''; }
    piece += char;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

function wrap(text: string, width: number, measure: (text: string) => number) {
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const word of paragraph.trim().split(/\s+/u)) {
      for (const piece of splitWord(word, width, measure)) {
        const candidate = line ? `${line} ${piece}` : piece;
        if (!line || measure(candidate) <= width) line = candidate;
        else { lines.push(line); line = piece; }
      }
    }
    return [...lines, line];
  });
}

function fitted(scene: Scene, text: string, bounds: Box, style: TextStyle) {
  const measure = (line: string) => scene.context.measureText(line).width;
  const minimum = Math.min(18, style.size);
  let size = style.size;
  for (; size >= minimum; size -= 2) {
    setFont(scene.context, { ...style, size });
    const lines = wrap(text, bounds.w, measure);
    if (lines.length * size * 1.23 <= bounds.h) return { lines, size };
  }
  setFont(scene.context, { ...style, size: minimum });
  const lines = wrap(text, bounds.w, measure).slice(0, Math.max(1, Math.floor(bounds.h / (minimum * 1.23))));
  const last = [...(lines.pop() ?? '')];
  while (last.length && measure(last.join('') + '…') > bounds.w) last.pop();
  return { lines: [...lines, last.join('') + '…'], size: minimum };
}

function text(scene: Scene, value: string, bounds: Box, style: TextStyle) {
  if (!value.trim()) return;
  const { size, lines } = fitted(scene, value, bounds, style);
  lines.forEach((line, index) => scene.graphics.push({
    ...bounds, ...style, y: bounds.y + index * size * 1.23, h: size * 1.23,
    type: 'text', line, size,
  }));
}

function rect(scene: Scene, bounds: Box, color: string) {
  scene.graphics.push({ type: 'rect', ...bounds, color });
}

export type SlideField = { field: TextField; value: string; box: Box; style: TextStyle };

/** Where a structured layout draws each of its text fields, so the same places can be typed on. */
export function textFields(slide: SlideContent, key: DeckTheme): SlideField[] {
  const theme = themes[key];
  const at = (field: TextField, bounds: Box, style: TextStyle) => ({ field, value: readField(slide, field) ?? '', box: bounds, style });
  if (slide.layout === 'title') return [
    at('title', box(88, 190, 1104, 243), { color: theme.ink, size: 84, bold: true }),
    at('subtitle', box(92, 447, 992, 168), { color: theme.secondary, size: 36 }),
  ];
  const title = at('title', box(88, 60, 1104, 88), { color: theme.ink, size: 57, bold: true });
  if (slide.layout === 'bullets') {
    const spacing = Math.min(106, 486 / Math.max(1, slide.bullets.length));
    return [title, ...slide.bullets.map((_, index) => at(`bullets.${index}`, box(125, 180 + index * spacing, 1055, spacing - 8), { color: theme.ink, size: 38 }))];
  }
  if (slide.layout === 'two-column') return [title, ...(['left', 'right'] as const).flatMap((side, index) => {
    const x = 88 + index * 586;
    return [at(`${side}.heading`, box(x, 180, 518, 72), { color: theme.accent, size: 35, bold: true }),
      at(`${side}.text`, box(x, 266, 518, 369), { color: theme.ink, size: 32 })];
  })];
  return [title];
}

function drawField(scene: Scene, { value, box: bounds, style }: SlideField) {
  text(scene, value, bounds, style);
}

function placeImage(scene: Scene, image: HTMLImageElement, bounds: Box) {
  const scale = Math.min(bounds.w / image.naturalWidth, bounds.h / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  scene.graphics.push({ type: 'image', image, ...box(bounds.x + (bounds.w - w) / 2, bounds.y + (bounds.h - h) / 2, w, h) });
}

const numberFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });

type Point = { x: number; y: number };

function segment(scene: Scene, from: Point, to: Point, color: string) {
  scene.graphics.push({ type: 'line', color, rising: to.y < from.y,
    ...box(from.x, Math.min(from.y, to.y), to.x - from.x, Math.abs(to.y - from.y)) });
}

function axisChart(scene: Scene, type: 'bar' | 'line', points: ChartData['points'], theme: Theme) {
  const at = valueScale(points);
  const yFor = (value: number) => 230 + 300 * at(value);
  const baseline = yFor(0);
  const band = 1068 / points.length;
  const bar = Math.min(band * .6, 136);
  rect(scene, box(106, baseline, 1068, 2), theme.line);
  let previous: Point | undefined;
  points.forEach(({ label, value }, index) => {
    const left = 106 + index * band;
    const spot = { x: left + band / 2, y: yFor(value) };
    if (type === 'bar') rect(scene, box(spot.x - bar / 2, Math.min(spot.y, baseline), bar, Math.max(2, Math.abs(spot.y - baseline))), theme.accent);
    else {
      rect(scene, box(spot.x - 5, spot.y - 5, 10, 10), theme.accent);
      if (previous) segment(scene, previous, spot, theme.accent);
      previous = spot;
    }
    const align = 'center' as const;
    text(scene, label, box(left + 2, 568, band - 4, 82), { color: theme.secondary, size: 22, align });
    const valueY = value < 0 ? spot.y + 6 : spot.y - 28;
    text(scene, numberFormat.format(value), box(left, valueY, band, 34), { color: theme.ink, size: 20, align });
  });
}

function pieChart(scene: Scene, points: ChartData['points'], theme: Theme) {
  const rows = points.length > 12 ? Math.ceil(points.length / 2) : points.length;
  const width = points.length > 12 ? 300 : 620;
  pieSlices(points).forEach(({ from, to, alpha }, index) => {
    if (to > from) scene.graphics.push({ type: 'wedge', color: theme.accent, alpha, from, to, ...box(106, 240, 390, 390) });
    const x = 550 + Math.floor(index / rows) * (width + 20);
    const y = 236 + index % rows * 34;
    scene.graphics.push({ type: 'rect', color: theme.accent, alpha, ...box(x, y + 9, 16, 16) });
    const { label, value } = points[index]!;
    text(scene, `${label}: ${numberFormat.format(value)}`, box(x + 28, y, width - 28, 34), { color: theme.ink, size: 22 });
  });
}

function drawChart(scene: Scene, type: ChartType, { series, points }: ChartData, theme: Theme) {
  text(scene, series, box(92, 177, 1050, 42), { color: theme.secondary, size: 26 });
  const drawn = drawnChartType(type, points);
  if (drawn === 'pie') pieChart(scene, points, theme);
  else axisChart(scene, drawn, points, theme);
}

function slideBody(scene: Scene, slide: Exclude<SlideContent, { layout: 'title' }>, theme: Theme, asset: SlideAsset, fields: SlideField[]) {
  switch (slide.layout) {
    case 'image':
      if (asset.image) placeImage(scene, asset.image, box(88, 164, 1104, 500));
      break;
    case 'chart':
      if (asset.chart) drawChart(scene, slide.chartType ?? 'bar', asset.chart, theme);
      break;
    case 'bullets':
      for (const field of fields) {
        if (!field.value.trim()) continue;
        rect(scene, box(94, field.box.y + 15, 11, 11), theme.accent);
        drawField(scene, field);
      }
      break;
    case 'two-column':
      rect(scene, box(638, 184, 2, 444), theme.line);
      fields.forEach((field) => drawField(scene, field));
  }
}

export function makeScene(context: CanvasRenderingContext2D, slide: SlideContent, key: DeckTheme, asset: SlideAsset) {
  const theme = themes[key];
  const scene: Scene = { background: theme.background, graphics: [], context };
  const fields = textFields(slide, key);
  if (slide.layout === 'title') {
    rect(scene, box(88, 146, 116, 9), theme.accent);
    fields.forEach((field) => drawField(scene, field));
  } else {
    const [title, ...body] = fields;
    drawField(scene, title!);
    rect(scene, box(88, 148, 1104, 2), theme.line);
    slideBody(scene, slide, theme, asset, body);
  }
  return scene;
}

export function drawScene({ background, graphics, context }: Scene) {
  context.fillStyle = background;
  context.fillRect(0, 0, slideWidth, slideHeight);
  for (const graphic of graphics) drawGraphic(context, graphic);
}

function drawShape(context: CanvasRenderingContext2D, shape: Exclude<Graphic, { type: 'text' | 'image' }>) {
  const { x, y, w, h } = shape;
  context.save();
  context.fillStyle = context.strokeStyle = shape.color;
  context.globalAlpha = shape.type === 'line' ? 1 : shape.alpha ?? 1;
  context.beginPath();
  if (shape.type === 'rect') context.fillRect(x, y, w, h);
  else if (shape.type === 'line') {
    context.lineWidth = 4;
    context.moveTo(x, shape.rising ? y + h : y);
    context.lineTo(x + w, shape.rising ? y : y + h);
    context.stroke();
  } else {
    const angle = (turn: number) => turn * 2 * Math.PI - Math.PI / 2;
    context.moveTo(x + w / 2, y + h / 2);
    context.arc(x + w / 2, y + h / 2, w / 2, angle(shape.from), angle(shape.to));
    context.fill();
  }
  context.restore();
}

function drawGraphic(context: CanvasRenderingContext2D, graphic: Scene['graphics'][number]) {
  const { x, y, w, h } = graphic;
  if (graphic.type === 'image') { context.drawImage(graphic.image, x, y, w, h); return; }
  if (graphic.type !== 'text') { drawShape(context, graphic); return; }
  context.fillStyle = graphic.color;
  setFont(context, graphic);
  context.textBaseline = 'middle';
  context.textAlign = graphic.align ?? 'left';
  const offset = graphic.align === 'center' ? w / 2 : graphic.align === 'right' ? w : 0;
  context.fillText(graphic.line, x + offset, y + h / 2);
}
