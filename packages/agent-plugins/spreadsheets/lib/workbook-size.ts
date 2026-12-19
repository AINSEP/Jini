import { fromBufferPromise } from "yauzl";

// Bound both the declared and actual expanded size before the workbook library allocates its XML.
export async function fitsWorkbookBudget(bytes: Buffer, budget: number): Promise<boolean> {
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, validateEntrySizes: true });
  let entries = 0;
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      // Limit directory overhead as well as the compressed payload's expansion.
      if (++entries > 2048 || total + entry.uncompressedSize > budget) return false;
      const stream = await zip.openReadStreamPromise(entry);
      for await (const chunk of stream) {
        total += chunk.length;
        if (total > budget) return false;
      }
    }
    return true;
  } finally {
    zip.close();
  }
}
