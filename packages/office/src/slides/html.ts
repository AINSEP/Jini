import { libraryRefs, escapeHtml, slideDocument } from '../slides.js';
import { defaultDeckStyle, type ChartData, type SlideContent, type SlideDeck } from '../slides.js';
import type { StyleGuide } from '../slides.js';
import type { SlideAssets } from './slide-ports.js';
import { sanitizeSlideHtml, sanitizeStyle } from './static-html.js';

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

async function structuredBody(content: SlideContent, assets: SlideAssets) {
  const title = escapeHtml(content.title);
  if (content.layout === 'title' || content.layout === 'html') {
    return `<main class="flex h-full flex-col justify-center px-16"><div class="mb-6 h-1 w-16 bg-accent"></div>` +
      `<h1 class="font-display text-6xl font-semibold tracking-tight">${title}</h1>` +
      (content.layout === 'title' ? `<p class="mt-4 text-2xl text-muted">${escapeHtml(content.subtitle)}</p>` : '') + '</main>';
  }
  let detail = '';
  if (content.layout === 'bullets') detail = `<ul class="grid list-disc gap-3 pl-7 text-2xl">${content.bullets.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
  if (content.layout === 'two-column') detail = `<div class="grid grid-cols-2 gap-10">${[content.left, content.right].map(({ heading, text }) =>
    `<section class="border-t border-line pt-4"><h2 class="mb-3 text-2xl font-semibold">${escapeHtml(heading)}</h2>` +
    `<p class="whitespace-pre-line text-lg text-muted">${escapeHtml(text)}</p></section>`).join('')}</div>`;
  if (content.layout === 'image' && content.image) detail = `<img class="h-[340px] w-full object-contain" src="${content.image.reference}" alt="${escapeHtml(content.image.alt)}">`;
  if (content.layout === 'chart' && content.source) detail = chartBody(await assets.chart(content.source));
  return `<main class="px-16 py-14"><h1 class="mb-6 font-display text-4xl font-semibold tracking-tight">${title}</h1>${detail}</main>`;
}

export function createSlideDocuments({ assets, compileCss }: { assets: SlideAssets; compileCss: (sources: readonly string[], style: StyleGuide) => Promise<string> }) {
  const imageCache = new Map<string, Promise<string>>();
  const image = (reference: string) => {
    let pending = imageCache.get(reference);
    if (!pending) {
      pending = assets.image(reference).then((bytes) => {
        const mime = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : 'image/jpeg';
        return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      }).catch((error: unknown) => { imageCache.delete(reference); throw error; });
      if (imageCache.size >= 16) imageCache.delete(imageCache.keys().next().value!);
      imageCache.set(reference, pending);
    }
    return pending;
  };
  return async (deck: SlideDeck, index: number, draft?: SlideContent) => {
    const content = draft ?? deck.slides[index]!.content;
    const style = sanitizeStyle(deck.style ?? defaultDeckStyle);
    const body = content.layout === 'html' && content.html ? sanitizeSlideHtml(content.html) : await structuredBody(content, assets);
    const sources = content.layout === 'html' && !content.chrome ? [body] : [style.header, body, style.footer];
    const refs = new Set(sources.flatMap((html) => [...libraryRefs(html)]));
    const [css, entries] = await Promise.all([compileCss(sources, style),
      Promise.all([...refs].map(async (ref) => [ref, await image(ref)] as const))]);
    return slideDocument({ css, body, content, style, index, total: deck.slides.length, title: deck.title, images: Object.fromEntries(entries) });
  };
}

export type SlideDocuments = ReturnType<typeof createSlideDocuments>;

export { sanitizeSlide, sanitizeStyle, sanitizeSlideHtml } from './static-html.js';
export { compileSlideCss } from './tailwind.js';
