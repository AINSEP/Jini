import { parentPort, workerData } from 'node:worker_threads';

// Raw text never renders HTML. The parser's default disallows external file access.
const { default: mammoth } = await import('mammoth');
const text = (await mammoth.extractRawText({ buffer: Buffer.from(workerData.bytes) })).value;
// Avoid duplicating oversized strings across the worker boundary.
const fits = text.length <= (workerData.maxCharacters ?? Number.MAX_SAFE_INTEGER) && Buffer.byteLength(text) <= workerData.maximum;
parentPort?.postMessage(fits ? text : null);
