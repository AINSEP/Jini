/** Vendor-neutral codec results and geometry are shared; CMS retains its explicit-undefined flatten input. */
import type { ImageCodecLimits, ImageMetadata, EncodedImage, ImageGeometry, ImageTileInput } from "@jini-ai/core/contracts/site/cms-media";
export type { ImageCodecLimits, ImageMetadata, EncodedImage, ImageGeometry, ImageTileInput } from "@jini-ai/core/contracts/site/cms-media";

export interface ImageEncodeInput extends ImageGeometry {
  source: Uint8Array; format: "png" | "jpeg" | "webp" | "avif";
  quality?: number; stripMetadata?: boolean; flatten?: { background: string } | undefined;
}
export interface ImageCodecPort {
  inspect(input: { source: Uint8Array }, options?: ImageCodecLimits): Promise<ImageMetadata>;
  encode(input: ImageEncodeInput, options?: ImageCodecLimits): Promise<EncodedImage>;
  encodeTiles(input: ImageTileInput, options?: { quality?: number }): Promise<(EncodedImage & { top: number })[]>;
}
