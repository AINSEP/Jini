import type { AgentHarnessAttachment } from './contracts.js';

/** How each accepted image type starts in base64. */
const images: ReadonlyMap<string, string> = new Map([['image/png', 'iVBOR'], ['image/jpeg', '/9j/'], ['image/gif', 'R0lG'], ['image/webp', 'UklG']]);
const textTypes = /^(?:text\/[\w.+-]+|image\/svg\+xml|application\/(?:[\w.-]+\+)?(?:json|xml|yaml|x-yaml|javascript|typescript|toml|csv))$/u;

function textBlock({ name, mediaType, data }: AgentHarnessAttachment) {
  const text = Buffer.from(data, 'base64').toString('utf8');
  return `<attachment name=${JSON.stringify(name)} type=${JSON.stringify(mediaType)}>\n${text}\n</attachment>`;
}

/**
 * Split a turn's files into what the model reads as text and what it receives as images.
 * @throws Naming the first file the model cannot take, so nothing is dropped without a word.
 */
export function splitAttachments(attachments: readonly AgentHarnessAttachment[] | undefined, readsImages: boolean) {
  const result = { text: [] as string[], images: [] as AgentHarnessAttachment[] };
  for (const file of attachments ?? []) {
    const mediaType = file.mediaType.toLowerCase().split(';')[0]!.trim();
    if (textTypes.test(mediaType)) {
      result.text.push(textBlock(file));
    } else if (!images.has(mediaType)) {
      throw new Error(`The attachment ${file.name} (${file.mediaType}) cannot be sent. Attach a PNG, JPEG, GIF or WebP image, or a text file.`);
    } else if (!file.data.startsWith(images.get(mediaType)!)) {
      throw new Error(`The attachment ${file.name} is not a ${mediaType} image.`);
    } else if (!readsImages) {
      throw new Error(`This model cannot read images, so the attachment ${file.name} (${file.mediaType}) was not sent. Choose a model that reads images.`);
    } else {
      // Image parts carry no file name everywhere. The model also gets the name and type as text.
      result.text.push(`Attached image: ${JSON.stringify(file.name)} (${mediaType})`);
      result.images.push({ ...file, mediaType });
    }
  }
  return { text: result.text.map(block => `\n\n${block}`).join(''), images: result.images };
}
