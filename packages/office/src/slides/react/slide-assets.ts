import type { DecksBridge, SlideContent } from '../../slides.js';
import type { SlideAssetReader } from './ports.js';
import type { SlideAsset } from './slide-design.js';

export function assetKey(content: SlideContent) {
  if (content.layout === 'image' && content.image) return JSON.stringify({ type: 'image', reference: content.image.reference });
  if (content.layout === 'chart' && content.source) return JSON.stringify({ type: 'chart', source: content.source });
  return '';
}

async function decodeImage(bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally { URL.revokeObjectURL(url); }
}

export async function readAsset(assets: SlideAssetReader, key: string): Promise<SlideAsset> {
  if (!key) return {};
  // The only source of this key is assetKey, which omits all unrelated slide fields.
  const request = JSON.parse(key) as Extract<Parameters<DecksBridge['request']>[0], { type: 'image' | 'chart' }>;
  if (request.type === 'image') return { image: await decodeImage(await assets.image(request.reference)) };
  return { chart: await assets.chart(request.source) };
}
