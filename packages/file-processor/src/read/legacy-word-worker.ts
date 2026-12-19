import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

// Only validated OLE bytes reach this parser. Never pass a path or dispatch ZIP input here.
const Word = createRequire(import.meta.url)('word-extractor') as new () => {
  extract(bytes: Buffer): Promise<{ getBody(): string }>;
};
const document = await new Word().extract(Buffer.from(workerData.bytes));
const text = document.getBody();
// Avoid duplicating oversized strings across the worker boundary.
parentPort?.postMessage(Buffer.byteLength(text) <= workerData.maximum ? text : null);
