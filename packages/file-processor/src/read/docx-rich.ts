import mammoth from 'mammoth';
import { FileProcessingError, type FileOperationOptions } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { matchesDocxRaster } from './docx-html.js';

type WordNode = { type: string; children?: WordNode[]; font?: string; fontSize?: number; styleName?: string };
const rasterMimes: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function directRunFormatting(node: WordNode): string {
  const values: string[] = [];
  if (node.font && /^[\p{L}\d ,'"-]{1,100}$/u.test(node.font)) values.push(`font-family: ${node.font}`);
  if (node.fontSize && node.fontSize <= 999) values.push(`font-size: ${node.fontSize}pt`);
  return values.join('; ');
}

type RunStyles = { maxRunStyles: number; styleMap: string[]; generatedStyles: Map<string, string>; byFormatting: Map<string, string> };

function rememberRun(node: WordNode, state: RunStyles): void {
  const formatting = directRunFormatting(node);
  if (!formatting) return;
  const known = state.byFormatting.get(formatting);
  if (known !== undefined) {
    node.styleName = known;
    return;
  }
  // Mammoth linearly scans style-map entries for every run. Bound the distinct direct formats.
  requireWithin({ count: state.generatedStyles.size + 1, max: state.maxRunStyles, message: 'The Word document contains too many distinct run styles.' });
  const id = `word-run-${state.generatedStyles.size}`;
  state.byFormatting.set(formatting, id);
  state.generatedStyles.set(id, formatting);
  state.styleMap.push(`r[style-name='${id}'] => span.${id}`);
  node.styleName = id;
}

function styleRuns(root: WordNode, state: RunStyles): WordNode {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.type === 'run') rememberRun(node, state);
    // Avoid spreading a long, untrusted child list onto the call stack.
    for (const child of node.children ?? []) pending.push(child);
  }
  return root;
}

type MammothOptions = NonNullable<Parameters<typeof mammoth.convertToHtml>[1]>;
function readImages({ maxOutputBytes, rasterValidation }: RichOptions, { signal }: FileOperationOptions): NonNullable<MammothOptions['convertImage']> {
  let imageBytes = 0;
  return mammoth.images.imgElement(async image => {
    signal?.throwIfAborted();
    // Mammoth continues after an image error. Do not reread more images once the cumulative cap trips.
    requireWithin({ count: imageBytes, max: maxOutputBytes, message: 'Word HTML images exceed the output byte limit.' });
    // Never read linked media or return a browser-active SVG or other declared image type.
    if (!rasterMimes.includes(image.contentType)) return { src: '' };
    const bytes = await image.readAsBuffer();
    // Some editors let the browser decode allowed raster payloads itself.
    if (rasterValidation !== 'declared-type' && !matchesDocxRaster({ bytes, mime: image.contentType })) return { src: '' };
    imageBytes += 4 * Math.ceil(bytes.length / 3);
    requireWithin({ count: imageBytes, max: maxOutputBytes, message: 'Word HTML images exceed the output byte limit.' });
    return { src: `data:${image.contentType};base64,${bytes.toString('base64')}` };
  });
}

type RichOptions = {
  buffer: Buffer;
  maxOutputBytes: number;
  maxRunStyles: number;
  preservePageBreaks?: boolean | undefined;
  rasterValidation: 'signature' | 'declared-type';
};

export async function convertRichDocx(input: RichOptions,
  options: FileOperationOptions): Promise<{ source: string; generatedStyles: ReadonlyMap<string, string> }> {
  const state: RunStyles = {
    maxRunStyles: input.maxRunStyles,
    styleMap: ['u => u', "p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"],
    generatedStyles: new Map(),
    byFormatting: new Map(),
  };
  // A void element survives Mammoth's empty-node simplifier and separates surrounding paragraphs.
  if (input.preservePageBreaks) state.styleMap.push("br[type='page'] => hr[data-page-break='true']:fresh");
  const result = await mammoth.convertToHtml({ buffer: input.buffer }, {
    externalFileAccess: false,
    includeEmbeddedStyleMap: false,
    styleMap: state.styleMap,
    convertImage: readImages(input, options),
    transformDocument: (root: WordNode) => styleRuns(root, state),
  });
  options.signal?.throwIfAborted();
  // Mammoth reports image converter failures as messages instead of rejecting the conversion.
  const imageError = result.messages.find(message => message.type === 'error');
  if (imageError?.type === 'error') {
    if (imageError.error instanceof FileProcessingError) throw imageError.error;
    throw new FileProcessingError({ code: 'denied', message: 'An embedded Word image could not be read.', cause: imageError.error });
  }
  return { source: result.value, generatedStyles: state.generatedStyles };
}
