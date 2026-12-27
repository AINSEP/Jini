import type { PdfLayoutLine } from '../form-types.js';

export const lineWorkBatch = 2048;
export const yieldLineWork = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const byPosition = (a: PdfLayoutLine, b: PdfLayoutLine) => a.y - b.y || a.x - b.x;

async function uniqueLines(sources: readonly (readonly PdfLayoutLine[])[]) {
  const lines = new Map<string, PdfLayoutLine>();
  let processed = 0;
  for (const source of sources) {
    for (const line of source) {
      lines.set(`${line.source} ${line.x} ${line.y} ${line.width}`, line);
      // Paint and outline may describe the same box, even in different batches.
      processed++;
      if (processed % lineWorkBatch === 0) await yieldLineWork();
    }
  }
  return lines;
}

async function sortedRuns(lines: Iterable<PdfLayoutLine>) {
  const runs: PdfLayoutLine[][] = [];
  let run: PdfLayoutLine[] = [];
  for (const line of lines) {
    run.push(line);
    // The native sort only holds the event loop for one batch at a time.
    if (run.length === lineWorkBatch) {
      runs.push(run.sort(byPosition));
      run = [];
      await yieldLineWork();
    }
  }
  runs.push(run.sort(byPosition));
  return runs;
}

function takeLeft(left: PdfLayoutLine | undefined, right: PdfLayoutLine | undefined) {
  return right === undefined || (left !== undefined && byPosition(left, right) <= 0);
}

async function mergeLines(left: PdfLayoutLine[], right: PdfLayoutLine[]) {
  const merged: PdfLayoutLine[] = [];
  let a = 0;
  let b = 0;
  while (a < left.length || b < right.length) {
    // Take the left line first on a tie to preserve the previous reading order.
    if (takeLeft(left[a], right[b])) {
      merged.push(left[a]!);
      a++;
    } else {
      merged.push(right[b]!);
      b++;
    }
    if (merged.length % lineWorkBatch === 0) await yieldLineWork();
  }
  return merged;
}

export async function orderPageLines(sources: readonly (readonly PdfLayoutLine[])[]) {
  const lines = await uniqueLines(sources);
  let runs = await sortedRuns(lines.values());
  // Merge progressively so even a wide final merge shares the event loop.
  while (runs.length > 1) {
    const merged: PdfLayoutLine[][] = [];
    for (let i = 0; i < runs.length; i += 2) {
      const left = runs[i]!;
      const right = runs[i + 1];
      merged.push(right ? await mergeLines(left, right) : left);
    }
    runs = merged;
  }
  return runs[0]!;
}
