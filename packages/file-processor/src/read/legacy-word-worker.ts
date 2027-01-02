import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

async function readBody(bytes: Buffer, parser: string): Promise<string> {
  // Separately dispatch verified ZIP data so the legacy parser only receives OLE.
  if (parser === 'docx') return readWithWordExtractor(bytes);
  return readLegacyBody(bytes);
}

function readLegacyBody(bytes: Buffer): Promise<string> {
  // Only validated OLE bytes reach this parser. Never pass a path or dispatch ZIP input here.
  return readWithWordExtractor(bytes);
}

async function readWithWordExtractor(bytes: Buffer): Promise<string> {
  const Word = createRequire(import.meta.url)('word-extractor') as new () => {
    extract(bytes: Buffer): Promise<{ getBody(): string }>;
  };
  return (await new Word().extract(bytes)).getBody();
}

const text = await readBody(Buffer.from(workerData.bytes), workerData.parser);
// Avoid duplicating oversized strings across the worker boundary.
const fits = text.length <= (workerData.maxCharacters ?? Number.MAX_SAFE_INTEGER) && Buffer.byteLength(text) <= workerData.maximum;
parentPort?.postMessage(fits ? text : null);
