import { Buffer } from 'node:buffer';

import { decodeAvif } from './adapters/avif-decoder.js';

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

export function isNativeMessageImage({ mimeType }: { mimeType: string }, _optional = {}): boolean {
  // AVIF is admitted for a full read because it is normalized to PNG before delivery.
  return mimeType === AVIF_MIME_TYPE || NATIVE_IMAGE_MIME_TYPES.has(mimeType);
}

/** Whether the runtime's own file tools can reach the source. */
function hasFilePath({ source, fileAccess }: { source: MessageAttachmentSource; fileAccess: boolean }): boolean {
  return fileAccess && Boolean(source.path);
}

/** The notice for an AVIF picture that neither image input nor file tools can get at. */
function unopenableAvifNotice({ source, fileAccess }: { source: MessageAttachmentSource; fileAccess: boolean }): string {
  // Models cannot open AVIF, so naming the path alone would send the assistant after an unreadable file.
  const where = hasFilePath({ source, fileAccess }) ? ` The file is at ${source.path}.` : '';
  return `${source.name}: this AVIF picture cannot be opened. Tell the person to attach it as a JPEG or PNG.${where}`;
}

/** The notice for an attachment that is not delivered as a native image. */
function fileNotice({ source, fileAccess }: { source: MessageAttachmentSource; fileAccess: boolean }): string {
  const video = source.mimeType.startsWith('video/');
  if (!fileAccess || !source.path) return `${source.name}: ${video ? 'video' : 'file'} attachments are unsupported by this runtime.`;
  return video
    ? `${source.name}: video attachments are unsupported by this runtime; the file is available at ${source.path}.`
    : `${source.name}: read the attached file at ${source.path}.`;
}

interface PreparedAttachment {
  image?: MessageAttachmentImage;
  imagePath?: string | undefined;
  notice?: string | undefined;
}

async function prepareAvif({ source, fileAccess, imageAccess }: { source: MessageAttachmentSource; fileAccess: boolean; imageAccess: boolean }): Promise<PreparedAttachment> {
  // A path to the source still contains AVIF, so retain it only as a regular file-access fallback.
  const notice = hasFilePath({ source, fileAccess }) ? fileNotice({ source, fileAccess }) : undefined;
  if (!imageAccess) return { notice: notice ?? unopenableAvifNotice({ source, fileAccess }) };
  try {
    const png = await decodeAvif({ bytes: source.bytes });
    return { image: { mimeType: 'image/png', data: Buffer.from(png).toString('base64') }, notice };
  } catch (error) {
    // The diagnostic stays with the attachment. Decoder errors can contain private input details.
    const unavailable = error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND';
    const detail = unavailable ? 'the AVIF decoder is unavailable.' : 'the image attachment could not be decoded.';
    // A source that did not decode is not one to read, so the person is asked for another format.
    return { notice: notice ? unopenableAvifNotice({ source, fileAccess }) : `${source.name}: ${detail}` };
  }
}

async function prepareAttachment({ source, fileAccess, imageAccess }: { source: MessageAttachmentSource; fileAccess: boolean; imageAccess: boolean }): Promise<PreparedAttachment> {
  const { mimeType, bytes, path, name } = source;
  if (mimeType === AVIF_MIME_TYPE) return await prepareAvif({ source, fileAccess, imageAccess });
  if (!isNativeMessageImage({ mimeType })) return { notice: fileNotice({ source, fileAccess }) };
  if (!imageAccess) return { notice: `${name}: image attachments are unsupported by this runtime.` };
  return { image: { mimeType, data: Buffer.from(bytes).toString('base64') }, imagePath: path };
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
    const { image, imagePath, notice } = await prepareAttachment({ source, fileAccess, imageAccess });
    if (image) images.push(image);
    if (imagePath) imagePaths.push(imagePath);
    if (notice) notices.push(notice);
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
