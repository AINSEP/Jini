/** A published price page and the day its figures were read. */
export interface ImagePriceSource {
  readonly url: string;
  readonly checkedOn: string;
}

export interface ImageCostRequest {
  readonly provider: string;
  readonly model: string;
  readonly size?: string;
  readonly count?: number;
  /** OpenAI only. Its `auto` quality has no fixed price. */
  readonly quality?: string;
  /** One entry per reference image; dimensions matter only where input is priced by megapixel. */
  readonly referenceImages?: readonly { readonly width?: number; readonly height?: number }[];
}

export type ImageCostQuote =
  | {
    readonly status: 'quoted';
    readonly minUsd: number;
    readonly maxUsd: number;
    /** Billed charges the range leaves out. */
    readonly excludes?: string;
    readonly source: ImagePriceSource;
  }
  | { readonly status: 'unknown'; readonly reason: string };

interface Range { readonly minUsd: number; readonly maxUsd: number; readonly excludes?: string }
interface Dimensions { readonly width: number; readonly height: number }
interface PriceRule {
  readonly source: ImagePriceSource;
  /** Price of one image with its inputs, or the reason it cannot be known. */
  readonly price: (request: ImageCostRequest, size: Dimensions) => Range | string;
}

const CHECKED_ON = '2026-12-22';

// The vendor states the rate per megapixel but neither the megapixel's size nor how a part is
// rounded, so the range runs from pro-rata binary megapixels to whole decimal ones.
const fewestMegapixels = ({ width, height }: Dimensions) => (width * height) / 1_048_576;
const mostMegapixels = ({ width, height }: Dimensions) => Math.ceil((width * height) / 1_000_000);

function isPixelDimension(value: number | undefined): value is number {
  return value !== undefined && value > 0 && Number.isSafeInteger(value);
}

function fluxPrice({ referenceImages = [] }: ImageCostRequest, size: Dimensions): Range | string {
  let minUsd = 0.03 + Math.max(0, fewestMegapixels(size) - 1) * 0.015;
  let maxUsd = 0.03 + (mostMegapixels(size) - 1) * 0.015;
  for (const { width, height } of referenceImages) {
    if (!isPixelDimension(width) || !isPixelDimension(height)) return 'Reference image dimensions are needed to price its input.';
    minUsd += fewestMegapixels({ width, height }) * 0.015;
    maxUsd += mostMegapixels({ width, height }) * 0.015;
  }
  return { minUsd, maxUsd };
}

function qwenPrice({ referenceImages = [] }: ImageCostRequest, { width, height }: Dimensions): Range {
  const pixels = width * height;
  const inputs = referenceImages.length * 0.00275;
  return {
    minUsd: (pixels > 2.25 * 1_048_576 ? 0.0688 : 0.0344) + inputs,
    maxUsd: (pixels > 2_250_000 ? 0.0688 : 0.0344) + inputs,
  };
}

const GPT_IMAGE_2_OUTPUT_USD: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  low: { '1024x1024': 0.006, '1024x1536': 0.005, '1536x1024': 0.005 },
  medium: { '1024x1024': 0.053, '1024x1536': 0.041, '1536x1024': 0.041 },
  high: { '1024x1024': 0.211, '1024x1536': 0.165, '1536x1024': 0.165 },
};

function gptImage2Price({ quality = '', referenceImages = [] }: ImageCostRequest, { width, height }: Dimensions): Range | string {
  if (referenceImages.length > 0) return 'Reference image input tokens have no fixed price.';
  const usd = GPT_IMAGE_2_OUTPUT_USD[quality]?.[width + 'x' + height];
  if (usd === undefined) return 'No published price for this quality and size.';
  return { minUsd: usd, maxUsd: usd, excludes: 'prompt input tokens' };
}

const deepInfraSource = (model: string): ImagePriceSource => ({ url: 'https://deepinfra.com/' + model, checkedOn: CHECKED_ON });

const PRICE_RULES: ReadonlyMap<string, PriceRule> = new Map<string, PriceRule>([
  ['deepinfra/black-forest-labs/FLUX-2-pro', { source: deepInfraSource('black-forest-labs/FLUX-2-pro'), price: fluxPrice }],
  ['deepinfra/Qwen/Qwen-Image-3.0-Pro', { source: deepInfraSource('Qwen/Qwen-Image-3.0-Pro'), price: qwenPrice }],
  ['openai/gpt-image-2', {
    source: { url: 'https://developers.openai.com/api/docs/guides/image-generation', checkedOn: CHECKED_ON },
    price: gptImage2Price,
  }],
]);

function parseSize(size: string | undefined): Dimensions | undefined {
  const match = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/u.exec(size ?? '');
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

const unknown = (reason: string): ImageCostQuote => ({ status: 'unknown', reason });
const roundUsd = (usd: number) => Math.round(usd * 1e6) / 1e6;

/**
 * Prices an image request from the vendor's published rates, without any I/O.
 * Anything the rates do not settle comes back as `unknown`, never as an estimate.
 */
export function quoteImageCost(request: ImageCostRequest): ImageCostQuote {
  const rule = PRICE_RULES.get(request.provider + '/' + request.model);
  if (!rule) return unknown('No published price is recorded for this model.');
  const size = parseSize(request.size);
  const count = request.count ?? 1;
  if (!size) return unknown('An exact image size is needed.');
  if (!Number.isSafeInteger(count) || count < 1) return unknown('The image count must be a positive integer.');
  const price = rule.price(request, size);
  if (typeof price === 'string') return unknown(price);
  return {
    status: 'quoted',
    ...price,
    minUsd: roundUsd(price.minUsd * count),
    maxUsd: roundUsd(price.maxUsd * count),
    source: rule.source,
  };
}
