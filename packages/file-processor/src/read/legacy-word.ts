import { createRequire } from 'node:module';
import { reportMissingEngine } from '../base/optional-engine.js';
import { Worker } from 'node:worker_threads';
import { FileProcessingError } from '../base/contracts.js';

function invalid(): never {
  throw new FileProcessingError({ code: 'denied', message: 'The legacy Word file has an invalid OLE header or sector count.' });
}

function validateOle(bytes: Buffer): void {
  if (bytes.length < 512 || bytes.toString('hex', 0, 8) !== 'd0cf11e0a1b11ae1') invalid();
  const shift = bytes.readUInt16LE(30);
  if (![9, 12].includes(shift) || bytes.readUInt16LE(32) !== 6) invalid();
  // FAT, mini-FAT and DIFAT counts control allocations before the first stream is decoded.
  const sectors = Math.floor(bytes.length / (1 << shift)) - 1;
  for (const offset of [44, 64, 72]) {
    if (bytes.readUInt32LE(offset) > sectors) invalid();
  }
}

function checkParserInstalled(packageName: string): void {
  // Resolve without running the parser outside its time- and heap-limited worker.
  try {
    createRequire(import.meta.url).resolve(packageName);
  } catch (cause) {
    reportMissingEngine(cause, [packageName]);
  }
}

export type WordTextParser = 'doc' | 'docx' | 'mammoth';

export async function isolatedWordText(
  { bytes, maximum, parser, maxCharacters }: { bytes: Buffer; maximum: number; parser: WordTextParser; maxCharacters?: number | undefined },
  signal?: AbortSignal,
): Promise<string> {
  // OLE controls sector allocation. DOCX callers already verify the archive contents.
  if (parser === 'doc') validateOle(bytes);
  checkParserInstalled(parser === 'mammoth' ? 'mammoth' : 'word-extractor');
  const label = parser === 'doc' ? 'Legacy Word' : 'Word';
  // Cyclic allocation chains can stall synchronous OLE parsers. Bound their lifetime and heap.
  const path = new URL(import.meta.url.endsWith('.ts') ? './legacy-word-worker.ts' : './legacy-word-worker.js', import.meta.url);
  const worker = new Worker(path, { workerData: { bytes, maximum, parser, maxCharacters }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 96 } });
  const stop = () => { void worker.terminate(); };
  signal?.addEventListener('abort', stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await new Promise<string | null>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new FileProcessingError({ code: 'too_large', message: `${label} extraction exceeded its time limit.` }));
        stop();
      }, 12_000);
      worker.once('message', resolve);
      worker.once('error', (cause: Error & { code?: string }) => {
        // An exhausted V8 heap is a resource refusal, even when the OLE byte count is small.
        if (cause.code === 'ERR_WORKER_OUT_OF_MEMORY') {
          reject(new FileProcessingError({ code: 'too_large', message: `${label} extraction exceeded its memory limit.`, cause }));
          return;
        }
        reject(cause);
      });
      worker.once('exit', () => reject(new FileProcessingError({ code: 'denied', message: `${label} extraction stopped before returning text.` })));
    });
    signal?.throwIfAborted();
    // A null reply means the worker avoided sending an oversized string.
    if (text === null) throw new FileProcessingError({ code: 'too_large', message: `${label} text exceeds the output byte limit.` });
    return text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    stop();
  }
}
