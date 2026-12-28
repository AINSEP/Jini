import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { firstPaintKey } from '../first-paint-key.js';
import type { ThemeBackdrop } from '../images.js';
import { asRecord } from '../manifest.js';

/** Pictures and font faces as they were painted; `source` names the imported theme they belong to. */
export type PaintedAssets = { source: string; fontCss: string; backdrop: ThemeBackdrop | undefined;
  preblurred?: ThemeBackdrop | undefined };

export type Painted = {
  attributes: Record<string, string>;
  layers: [name: string, css: string][];
  assets: PaintedAssets;
};

export type FirstPaintOption = boolean | {
  /** Above this many characters, fonts and pictures are left out of the saved look. Default 1,500,000. */
  maxChars?: number;
};

const defaultMaxChars = 1_500_000;

function serialize({ attributes, layers, assets }: Painted, lean: boolean): string {
  const { source, fontCss, backdrop, preblurred } = assets;
  // Without its picture the page must not claim to have one.
  const { 'data-backdrop': _backdrop, 'data-preblurred-wallpaper': _preblurred, ...withoutBackdrop } = attributes;
  return JSON.stringify({
    version: 1,
    attributes: lean ? withoutBackdrop : attributes,
    layers: [['fonts', lean ? '' : fontCss], ...layers],
    ...(!lean && { source, ...(backdrop && { backdrop }), ...(preblurred && { preblurred }) }),
  });
}

export function createFirstPaintCache(browser: Window, cacheKey: string, option: FirstPaintOption, report: (error: unknown) => void) {
  const key = firstPaintKey(cacheKey);
  const maxChars = (typeof option === 'object' ? option.maxChars : undefined) ?? defaultMaxChars;
  let written: string | undefined;

  function store(value: string): boolean {
    return orFallbackSync({
      step: 'save the first paint', fallback: false,
      work: () => { browser.localStorage.setItem(key, value); return true; },
    }, { observe: ({ error }) => report(error) });
  }

  return function save(painted: Painted): void {
    const full = serialize(painted, false);
    if (full === written) return;
    written = full;
    if (full.length <= maxChars && store(full)) return;
    // A full store can still take the colours; an older look must not be painted instead.
    if (!store(serialize(painted, true))) {
      orFallbackSync({ step: 'forget the first paint', fallback: undefined, work: () => browser.localStorage.removeItem(key) },
        { observe: ({ error }) => report(error) });
    }
  };
}

/** The assets saved with the last paint, so an imported theme keeps them while the port reloads them. */
export function readPaintedAssets(browser: Window, cacheKey: string, report: (error: unknown) => void): PaintedAssets | undefined {
  return orFallbackSync({
    step: 'read the first paint', fallback: undefined,
    work: () => {
      const raw = asRecord(JSON.parse(browser.localStorage.getItem(firstPaintKey(cacheKey)) ?? 'null'));
      if (raw?.version !== 1 || typeof raw.source !== 'string' || !Array.isArray(raw.layers)) return undefined;
      const fonts = (raw.layers as unknown[]).find(layer => Array.isArray(layer) && layer[0] === 'fonts') as unknown[] | undefined;
      return { source: raw.source, fontCss: typeof fonts?.[1] === 'string' ? fonts[1] : '',
        backdrop: raw.backdrop as ThemeBackdrop | undefined };
    },
  }, { observe: ({ error }) => report(error) });
}
