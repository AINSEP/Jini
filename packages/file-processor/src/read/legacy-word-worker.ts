import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

async function readBody(bytes: Buffer, parser: string): Promise<string> {
  // Preserve the original DOCX whitespace for callers that select the default.
  if (parser === 'mammoth') {
    const { default: mammoth } = await import('mammoth');
    return (await mammoth.extractRawText({ buffer: bytes })).value;
  }
  const Word = createRequire(import.meta.url)('word-extractor') as new () => {
    extract(bytes: Buffer): Promise<{ getBody(): string }>;
  };
  return (await new Word().extract(bytes)).getBody();
}

const text = await readBody(Buffer.from(workerData.bytes), workerData.parser);
// Avoid duplicating oversized strings across the worker boundary.
const fits = text.length <= (workerData.maxCharacters ?? Number.MAX_SAFE_INTEGER) && Buffer.byteLength(text) <= workerData.maximum;
parentPort?.postMessage(fits ? text : null);
