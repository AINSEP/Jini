/** Bounds the decoder and output. A 1536px square RGBA image fits the 10 MiB image budget. */
export async function decodeAvif({ bytes }: { bytes: Uint8Array }): Promise<Uint8Array> {
  const { default: sharp } = await import('sharp');
  return sharp(bytes, { limitInputPixels: 32_000_000 })
    .timeout({ seconds: 5 })
    .autoOrient()
    .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
}
