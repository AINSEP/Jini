import { sniffBinaryMedia } from '@jini-ai/core/primitives';
import { escapeHtml, slideDocument } from '../slides.js';
import { drawnLibraryRefs } from './slide-html.js';
import { defaultDeckStyle, type ChartData, type ChartType, type SlideContent, type SlideDeck } from '../slides.js';
import { drawnChartType, pieSlices, valueScale } from './chart-layout.js';
import type { StyleGuide } from '../slides.js';
import type { SlideAssets } from './slide-ports.js';
import { sanitizeSlideHtml, sanitizeStyle } from './static-html.js';
import { editableSlideHtml, unstampedHtml } from './stamp-text.js';
import { fieldStampAttribute, type TextField } from './typed-text.js';

function chartBody({ series, points }: ChartData) {
  const min = Math.min(0, ...points.map(({ value }) => value));
  const max = Math.max(0, ...points.map(({ value }) => value));
  const scale = Math.max(Math.abs(min), Math.abs(max), Number.MIN_VALUE);
  const fraction = (value: number) => (value / scale - min / scale) / (max / scale - min / scale || 1);
  const zero = fraction(0) * 100;
  const format = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
  const bars = points.map(({ label, value }) => {
    const end = fraction(value) * 100;
    return `<div class="flex items-center gap-3"><span class="w-36 truncate">${escapeHtml(label)}</span>` +
      `<div class="relative h-3 flex-1 bg-line"><div class="absolute h-full bg-accent" style="left:${Math.min(zero, end)}%;width:${Math.abs(end - zero)}%"></div></div>` +
      `<strong class="w-20 text-right">${escapeHtml(format.format(value))}</strong></div>`;
  });
  return `<p class="mb-3 text-muted">${escapeHtml(series)}</p><div class="grid gap-1 ${bars.length > 12 ? 'grid-cols-2 gap-x-6' : ''}">${bars.join('')}</div>`;
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });

function columnMarks(points: ChartData['points']) {
  const at = valueScale(points);
  const band = 1000 / points.length;
  const zero = 10 + at(0) * 280;
  return points.map(({ value }, index) => {
    const y = 10 + at(value) * 280;
    return `<rect class="fill-accent" x="${(index + .2) * band}" y="${Math.min(y, zero)}" width="${band * .6}" height="${Math.abs(y - zero)}"></rect>`;
  }).join('');
}

function lineMarks(points: ChartData['points']) {
  const at = valueScale(points);
  const spots = points.map(({ value }, index) => `${(index + .5) * 1000 / points.length} ${10 + at(value) * 280}`);
  // Zero-length round-capped strokes stay circular when the plot is stretched.
  const dots = spots.map((spot) => `M${spot}h0`).join('');
  return `<polyline class="stroke-accent" fill="none" stroke-width="3" vector-effect="non-scaling-stroke" points="${spots.join(',')}"></polyline>` +
    `<path class="stroke-accent" stroke-width="10" stroke-linecap="round" vector-effect="non-scaling-stroke" d="${dots}"></path>`;
}

function axisPlot(type: 'bar' | 'line', points: ChartData['points']) {
  const zero = 10 + valueScale(points)(0) * 280;
  const marks = type === 'line' ? lineMarks(points) : columnMarks(points);
  const labels = points.map(({ label, value }) => `<span class="min-w-0 flex-1 text-center"><span class="block truncate">${escapeHtml(label)}</span>` +
    `<strong>${escapeHtml(compact.format(value))}</strong></span>`).join('');
  return `<svg class="h-[250px] w-full" viewBox="0 0 1000 300" preserveAspectRatio="none"><rect class="fill-line" x="0" y="${zero}" width="1000" height="1"></rect>${marks}</svg>` +
    `<div class="flex text-xs">${labels}</div>`;
}

function wedge({ from, to, alpha }: ReturnType<typeof pieSlices>[number]) {
  const paint = `class="fill-accent" fill-opacity="${alpha}"`;
  if (to - from >= 1 - 1e-9) return `<circle ${paint} r="1"></circle>`;
  const edge = (turn: number) => `${Math.sin(turn * 2 * Math.PI)} ${-Math.cos(turn * 2 * Math.PI)}`;
  return `<path ${paint} d="M0 0L${edge(from)}A1 1 0 ${Number(to - from > .5)} 1 ${edge(to)}Z"></path>`;
}

function piePlot(points: ChartData['points']) {
  const slices = pieSlices(points);
  const legend = points.map(({ label, value }, index) => `<li class="flex items-center gap-2">` +
    `<svg class="h-3 w-3 shrink-0" viewBox="0 0 1 1"><rect class="fill-accent" fill-opacity="${slices[index]!.alpha}" width="1" height="1"></rect></svg>` +
    `<span class="min-w-0 flex-1 truncate">${escapeHtml(label)}</span><strong>${escapeHtml(compact.format(value))}</strong></li>`).join('');
  return `<div class="flex gap-10"><svg class="h-[300px] w-[300px] shrink-0" viewBox="-1 -1 2 2">${slices.map(wedge).join('')}</svg>` +
    `<ul class="grid flex-1 content-start gap-1 text-sm ${points.length > 12 ? 'grid-cols-2 gap-x-6' : ''}">${legend}</ul></div>`;
}

function plotBody(type: ChartType, { series, points }: ChartData) {
  const drawn = drawnChartType(type, points);
  return `<p class="mb-3 text-muted">${escapeHtml(series)}</p>${drawn === 'pie' ? piePlot(points) : axisPlot(drawn, points)}`;
}

async function chartDetail({ source, chartType }: Extract<SlideContent, { layout: 'chart' }>, assets: SlideAssets) {
  if (!source) return '';
  const data = await assets.chart(source);
  return chartType ? plotBody(chartType, data) : chartBody(data);
}

async function structuredBody(content: SlideContent, assets: SlideAssets, editable = false) {
  const title = escapeHtml(content.title);
  const field = (name: TextField) => editable ? ` ${fieldStampAttribute}="${name}"` : '';
  if (content.layout === 'title' || content.layout === 'html') {
    return `<main class="flex h-full flex-col justify-center px-16"><div class="mb-6 h-1 w-16 bg-accent"></div>` +
      `<h1 class="font-display text-6xl font-semibold tracking-tight"${field('title')}>${title}</h1>` +
      (content.layout === 'title' ? `<p class="mt-4 text-2xl text-muted"${field('subtitle')}>${escapeHtml(content.subtitle)}</p>` : '') + '</main>';
  }
  let detail = '';
  if (content.layout === 'bullets') {
    const bullet = (item: string, index: number) => {
      const name: TextField = `bullets.${index}`;
      return `<li${field(name)}>${escapeHtml(item)}</li>`;
    };
    detail = `<ul class="grid list-disc gap-3 pl-7 text-2xl">${content.bullets.map(bullet).join('')}</ul>`;
  }
  if (content.layout === 'two-column') {
    const column = (side: 'left' | 'right') => {
      const headingName: TextField = `${side}.heading`;
      const textName: TextField = `${side}.text`;
      return `<section class="border-t border-line pt-4"><h2 class="mb-3 text-2xl font-semibold"${field(headingName)}>${escapeHtml(content[side].heading)}</h2>` +
        `<p class="whitespace-pre-line text-lg text-muted"${field(textName)}>${escapeHtml(content[side].text)}</p></section>`;
    };
    detail = `<div class="grid grid-cols-2 gap-10">${(['left', 'right'] as const).map(column).join('')}</div>`;
  }
  if (content.layout === 'image' && content.image) detail = `<img class="h-[340px] w-full object-contain" src="${content.image.reference}" alt="${escapeHtml(content.image.alt)}">`;
  if (content.layout === 'chart') detail = await chartDetail(content, assets);
  return `<main class="px-16 py-14"><h1 class="mb-6 font-display text-4xl font-semibold tracking-tight"${field('title')}>${title}</h1>${detail}</main>`;
}

/** The slide's markup. `sources` decide the CSS and images it needs; `marked` and `chrome` are what the page shows. */
async function slideParts({ content, style, assets, editable, boxes }: {
  content: SlideContent; style: ReturnType<typeof sanitizeStyle>; assets: SlideAssets; editable: boolean; boxes: boolean;
}) {
  const custom = content.layout === 'html' && content.html ? content.html : undefined;
  const body = custom === undefined ? await structuredBody(content, assets, editable) : sanitizeSlideHtml(custom);
  const sources = content.layout === 'html' && !content.chrome ? [body] : [style.header, body, style.footer];
  const marked = editable && custom !== undefined ? editableSlideHtml(custom, { boxes }) : body;
  const chrome = editable ? { ...style, header: unstampedHtml(style.header), footer: unstampedHtml(style.footer) } : style;
  return { sources, marked, chrome };
}

export function createSlideDocuments({ assets, compileCss }: { assets: SlideAssets; compileCss: (sources: readonly string[], style: StyleGuide) => Promise<string> }) {
  const imageCache = new Map<string, Promise<string>>();
  const image = (reference: string) => {
    let pending = imageCache.get(reference);
    if (!pending) {
      pending = assets.image(reference).then((bytes) => {
        const type = sniffBinaryMedia({ body: bytes });
        const mime = type?.startsWith('image/') ? type : 'image/jpeg';
        return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      }).catch((error: unknown) => { imageCache.delete(reference); throw error; });
      if (imageCache.size >= 16) imageCache.delete(imageCache.keys().next().value!);
      imageCache.set(reference, pending);
    }
    return pending;
  };
  // An editable preview marks the slide's own text for the editor. Exports and thumbnails never ask for it.
  return async (deck: SlideDeck, index: number, draft?: SlideContent, marks: { editable?: boolean | undefined; boxes?: boolean | undefined } = {}) => {
    const content = draft ?? deck.slides[index]!.content;
    const style = sanitizeStyle(deck.style ?? defaultDeckStyle);
    const { sources, marked, chrome } = await slideParts({ content, style, assets, editable: Boolean(marks.editable), boxes: Boolean(marks.boxes) });
    const refs = new Set(sources.flatMap((html) => [...drawnLibraryRefs(html)]));
    const [css, entries] = await Promise.all([compileCss(sources, style),
      Promise.all([...refs].map(async (ref) => [ref, await image(ref)] as const))]);
    return slideDocument({ css, body: marked, content, style: chrome, index, total: deck.slides.length, title: deck.title, images: Object.fromEntries(entries) });
  };
}

export type SlideDocuments = ReturnType<typeof createSlideDocuments>;

export { sanitizeSlide, sanitizeStyle, sanitizeSlideHtml } from './static-html.js';
export { compileSlideCss } from './tailwind.js';
