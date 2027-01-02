import { createRequire } from 'node:module';
import { validateDocumentIngress, type DocumentArchiveReaderPort } from '../../document-ingress.js';
import { DOCUMENT_CONTENT_TYPES } from '../../document-types.js';
import { boundDocumentText, DocumentTextExtractionError, type DocumentTextExtractorPort } from '../../document-text.js';
import { MediaValidationError } from '../../types.js';
import { mammothText, WORD_TEXT_LIMITS, WordWorkerRefusal } from './mammoth-text.js';
import { loadDocumentTextModule } from './optional-module.js';

interface MammothModule {
  extractRawText(input: { buffer: Buffer }): Promise<{ value: string }>;
}
type MammothImport = MammothModule | { default: MammothModule };

type WordTextReader = (input: { buffer: Buffer; signal: AbortSignal | undefined }) => Promise<string>;

/** The worker reader, or an injected module's own. A missing library is reported before the file is opened. */
async function wordTextReader(loadModule: (() => Promise<MammothImport>) | undefined): Promise<WordTextReader> {
  if (!loadModule) {
    // Resolve without running the parser outside its time- and heap-limited worker.
    await loadDocumentTextModule({ name: 'mammoth', load: async () => createRequire(import.meta.url).resolve('mammoth') });
    return ({ buffer, signal }) => mammothText({ bytes: buffer, maximum: WORD_TEXT_LIMITS.maxTextBytes }, signal);
  }
  const loaded = await loadDocumentTextModule<MammothImport>({ name: 'mammoth', load: loadModule });
  const sdk = 'default' in loaded ? loaded.default : loaded;
  return async ({ buffer }) => (await sdk.extractRawText({ buffer })).value;
}

function wordFailureMessage(cause: unknown): string {
  const reason = cause instanceof WordWorkerRefusal ? cause.reason : 'ended';
  switch (reason) {
    case 'time': return 'Word text extraction took too long and was stopped.';
    case 'memory': return 'Word text extraction needed too much memory and was stopped.';
    case 'size': return 'The Word document has more text than can be read.';
    case 'ended': return 'Word text extraction failed; the file may be invalid or password-protected.';
  }
}

/** Optional DOCX adapter. Reuses ingress's 40 MiB expansion/entry/ratio/XML guards before parsing.
 * Mammoth parses the validated archive in a worker with a deadline and its own heap, as
 * `@jini-ai/file-processor` does; DOCX has no stable rendered page count.
 * @param required.archiveReader Existing bounded archive reader supplied by the host.
 * @param optional.loadModule Loader port for deterministic adapter tests; its module parses in this thread.
 * @returns Plain text capped by maxCharacters; library failures become typed errors.
 * @complexity O(expanded archive bytes + text), bounded by ingress and output policy.
 * @example createMammothDocumentTextExtractor({ archiveReader })
 */
export function createMammothDocumentTextExtractor({ archiveReader }: { archiveReader: DocumentArchiveReaderPort },
  { loadModule }: { loadModule?: () => Promise<MammothImport> } = {}): DocumentTextExtractorPort {
  return { contentType: DOCUMENT_CONTENT_TYPES.docx, async extract({ bytes, limits }, { signal }: { signal?: AbortSignal } = {}) {
    signal?.throwIfAborted();
    const readText = await wordTextReader(loadModule);
    if (bytes.byteLength > WORD_TEXT_LIMITS.maxInputBytes) {
      throw new MediaValidationError({ message: `Word text can be read from files up to ${WORD_TEXT_LIMITS.maxInputBytes / (1024 * 1024)} MiB` });
    }
    // Keep admission failures intact; do not let an archive bomb reach the optional parser.
    await validateDocumentIngress({ filename: 'document.docx', bytes }, { archiveReader });
    try {
      signal?.throwIfAborted();
      // Raw-text mode accepts bytes only; Mammoth keeps external file access disabled by default.
      const { convertVerifiedDocxEquations } = await import('./docx-equations.js');
      const buffer = await convertVerifiedDocxEquations({ bytes: Buffer.from(bytes) });
      signal?.throwIfAborted();
      const value = await readText({ buffer, signal });
      signal?.throwIfAborted();
      return boundDocumentText({ text: value, maxCharacters: limits.maxCharacters });
    } catch (cause) {
      throw new DocumentTextExtractionError({ code: 'DOCUMENT_TEXT_FAILED', message: wordFailureMessage(cause), cause });
    }
  } };
}
