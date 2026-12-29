import { Buffer } from 'node:buffer';

export interface MessageAttachmentImage {
  readonly mimeType: string;
  readonly data: string;
}
export interface MessageAttachmentSource {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly path?: string;
}
export interface MessageAttachmentReader {
  (required: { ref: string }, optional: Record<string, never>): Promise<MessageAttachmentSource>;
}

/** MIME types a runtime with image access receives as native image input; any other type is a file. */
const AVIF_MIME_TYPE = 'image/avif';
const NATIVE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Bounds the decoder and output. A 1536px square RGBA image fits the 10 MiB image budget. */
async function decodeAvif({ bytes }: { bytes: Uint8Array }): Promise<Uint8Array | undefined> {
  try {
    const { default: sharp } = await import('sharp');
    return await sharp(bytes, { limitInputPixels: 32_000_000 })
      .timeout({ seconds: 5 })
      .autoOrient()
      .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    // The diagnostic stays with the attachment. Decoder errors can contain private input details.
    return undefined;
  }
}

export function isNativeMessageImage({ mimeType }: { mimeType: string }, _optional = {}): boolean {
  // AVIF is admitted for a full read because it is normalized to PNG before delivery.
  return mimeType === AVIF_MIME_TYPE || NATIVE_IMAGE_MIME_TYPES.has(mimeType);
}

/** The notice for an attachment that is not delivered as a native image. */
function fileNotice({ source, fileAccess }: { source: MessageAttachmentSource; fileAccess: boolean }): string {
  const video = source.mimeType.startsWith('video/');
  if (!fileAccess || !source.path) return `${source.name}: ${video ? 'video' : 'file'} attachments are unsupported by this runtime.`;
  return video
    ? `${source.name}: video attachments are unsupported by this runtime; the file is available at ${source.path}.`
    : `${source.name}: read the attached file at ${source.path}.`;
}

async function prepareImage({ mimeType, bytes }: MessageAttachmentSource): Promise<MessageAttachmentImage | undefined> {
  if (mimeType !== AVIF_MIME_TYPE) return { mimeType, data: Buffer.from(bytes).toString('base64') };
  const png = await decodeAvif({ bytes });
  return png === undefined ? undefined : { mimeType: 'image/png', data: Buffer.from(png).toString('base64') };
}

/** One byte-bearing message path for CLI and API consumers. The host reader owns authorization,
 * integrity and MIME sniffing; this module never opens a caller-selected path itself. Unsupported
 * files are explicit so the model cannot mistake a filename for content it has received. */
export async function prepareMessageAttachments(
  { refs, read }: { refs: readonly string[]; read: MessageAttachmentReader },
  { fileAccess = false, imageAccess = true }: { fileAccess?: boolean; imageAccess?: boolean } = {},
): Promise<{ images: MessageAttachmentImage[]; imagePaths: string[]; notice: string }> {
  const images: MessageAttachmentImage[] = [];
  const notices: string[] = [];
  const imagePaths: string[] = [];
  for (const ref of refs) {
    const source = await read({ ref }, {});
    if (!isNativeMessageImage({ mimeType: source.mimeType })) {
      notices.push(fileNotice({ source, fileAccess }));
      continue;
    }
    if (!imageAccess) {
      notices.push(`${source.name}: image attachments are unsupported by this runtime.`);
      continue;
    }
    const image = await prepareImage(source);
    if (image === undefined) {
      notices.push(`${source.name}: the image attachment could not be decoded.`);
      continue;
    }
    // A path to the source still contains the original bytes and format.
    if (source.path && source.mimeType === image.mimeType) imagePaths.push(source.path);
    images.push(image);
  }
  return { images, imagePaths, notice: notices.length ? `\n\nAttachments to this message:\n${notices.join('\n')}` : '' };
}

/** Stream-JSON runtimes use the same normalized pixels as provider APIs. */
export function messageContentWithImages(
  { prompt, images }: { prompt: string; images: readonly MessageAttachmentImage[] }, _optional = {},
) {
  return [
    { type: 'text' as const, text: prompt },
    ...images.map(image => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: image.mimeType, data: image.data } })),
  ];
}
