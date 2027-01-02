import { createRequire } from 'node:module';
import { reportMissingEngine } from '../base/optional-engine.js';
import { FileProcessingError } from '../base/contracts.js';
import { mammothText, runWordWorker, WordWorkerRefusal } from './mammoth-text.js';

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
  try {
    if (parser === 'mammoth') return await mammothText({ bytes, maximum, maxCharacters }, signal);
    const worker = new URL(import.meta.url.endsWith('.ts') ? './legacy-word-worker.ts' : './legacy-word-worker.js', import.meta.url);
    return await runWordWorker({ worker, workerData: { bytes, maximum, parser, maxCharacters } }, signal);
  } catch (cause) {
    if (!(cause instanceof WordWorkerRefusal)) throw cause;
    throw stoppedError(cause, label);
  }
}

function stoppedError(stopped: WordWorkerRefusal, label: string): FileProcessingError {
  const cause = stopped.cause === undefined ? {} : { cause: stopped.cause };
  switch (stopped.reason) {
    case 'time': return new FileProcessingError({ code: 'too_large', message: `${label} extraction exceeded its time limit.` });
    case 'memory': return new FileProcessingError({ code: 'too_large', message: `${label} extraction exceeded its memory limit.`, ...cause });
    case 'size': return new FileProcessingError({ code: 'too_large', message: `${label} text exceeds the output byte limit.` });
    case 'ended': return new FileProcessingError({ code: 'denied', message: `${label} extraction stopped before returning text.` });
  }
}
