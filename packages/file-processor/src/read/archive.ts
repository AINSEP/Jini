import yauzl from 'yauzl';
import { FileProcessingError, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';

type Zip = Awaited<ReturnType<typeof yauzl.fromBufferPromise>>;
type Entry = Parameters<Zip['openReadStreamPromise']>[0];

function checkEntry(entry: Entry): void {
  if ((entry.generalPurposeBitFlag & 0x41) !== 0) {
    throw new FileProcessingError({ code: 'denied', message: 'Password-protected Office documents are not supported.' });
  }
}

async function verifyStream({ zip, entry }: { zip: Zip; entry: Entry }, { signal }: FileOperationOptions = {}): Promise<void> {
  const stream = await zip.openReadStreamPromise(entry);
  let bytes = 0;
  // This verifies actual inflate size, not just the attacker-controlled central directory.
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    requireWithin({ count: bytes, max: entry.uncompressedSize, message: 'An Office archive entry expanded past its declared size.' });
  }
}

export async function guardOfficeArchive(
  { bytes, limits }: { bytes: Uint8Array; limits: FileReadLimits }, options: FileOperationOptions = {},
): Promise<void> {
  options.signal?.throwIfAborted();
  requireWithin({ count: bytes.byteLength, max: limits.maxInputBytes, message: 'The Office file exceeds the input byte limit.' });
  const zip = await yauzl.fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  try {
    requireWithin({ count: zip.entryCount, max: 2048, message: 'The Office archive has too many parts.' });
    let expanded = 0;
    for await (const entry of zip.eachEntry()) {
      checkEntry(entry);
      expanded += entry.uncompressedSize;
      requireWithin({ count: expanded, max: limits.maxExpandedBytes, message: 'The Office archive exceeds the expanded byte limit.' });
      await verifyStream({ zip, entry }, options);
    }
  } finally {
    zip.close();
  }
}
