interface Line {
  line: number;
  text: string;
}

export interface DiffRow {
  left?: Line | undefined;
  right?: Line | undefined;
  changed: boolean;
}

export type FileDiffResult =
  | { rows: DiffRow[]; bounded: false; added: number; removed: number }
  | { rows: DiffRow[]; bounded: true; added: undefined; removed: undefined };

function numberedLines(source: string | null): Line[] {
  const text = source ?? '';
  const lines: Line[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline + 1;
    lines.push({ line: lines.length + 1, text: text.slice(start, end) });
    start = end;
  }
  return lines;
}

function commonEdges(left: Line[], right: Line[]) {
  const limit = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < limit && left[prefix]!.text === right[prefix]!.text) prefix++;
  let suffix = 0;
  // Limit the suffix to the unmatched lines so equal files are emitted only once.
  while (suffix < limit - prefix && left.at(-1 - suffix)?.text === right.at(-1 - suffix)?.text) suffix++;
  return { prefix, suffix };
}

function subsequenceLengths(left: Line[], right: Line[], width: number): Uint16Array {
  const lengths = new Uint16Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      const cell = i * width + j;
      lengths[cell] = left[i]!.text === right[j]!.text
        ? 1 + lengths[cell + width + 1]!
        : Math.max(lengths[cell + width]!, lengths[cell + 1]!);
    }
  }
  return lengths;
}

function appendEdits(rows: DiffRow[], left: Line[], right: Line[]): void {
  for (let offset = 0; offset < Math.max(left.length, right.length); offset++) {
    rows.push({ left: left[offset], right: right[offset], changed: true });
  }
}

function alignEdits(left: Line[], right: Line[]): DiffRow[] {
  const width = right.length + 1;
  const lengths = subsequenceLengths(left, right, width);
  const rows: DiffRow[] = [];
  let leftStart = 0;
  let rightStart = 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const cell = i * width + j;
    if (left[i]!.text === right[j]!.text) {
      // A matching line anchors the preceding edit block on both sides.
      appendEdits(rows, left.slice(leftStart, i), right.slice(rightStart, j));
      rows.push({ left: left[i], right: right[j], changed: false });
      i++;
      j++;
      leftStart = i;
      rightStart = j;
    } else if (lengths[cell + width]! >= lengths[cell + 1]!) {
      // Prefer advancing the left side on ties for deterministic alignment.
      i++;
    } else {
      j++;
    }
  }
  appendEdits(rows, left.slice(leftStart), right.slice(rightStart));
  return rows;
}

function boundedResult(): FileDiffResult {
  return { rows: [], bounded: true, added: undefined, removed: undefined };
}

/** Align numbered lines for side-by-side display, preserving original line endings. */
export function fileDiff(before: string | null, after: string | null): FileDiffResult {
  // Let the caller show the original files when allocating diff rows would exceed the display budget.
  if (Math.max(before?.length ?? 0, after?.length ?? 0) > 256_000) return boundedResult();
  const left = numberedLines(before);
  const right = numberedLines(after);
  if (Math.max(left.length, right.length) > 5_000) return boundedResult();

  const { prefix, suffix } = commonEdges(left, right);
  const leftEnd = left.length - suffix;
  const rightEnd = right.length - suffix;
  // Only the unmatched middle needs a table. A million 16-bit entries use 2 MiB.
  if ((leftEnd - prefix + 1) * (rightEnd - prefix + 1) > 1_048_576) return boundedResult();
  const middle = alignEdits(left.slice(prefix, leftEnd), right.slice(prefix, rightEnd));
  const rows = left.slice(0, prefix).map((line, index): DiffRow => ({
    left: line, right: right[index], changed: false,
  }));
  rows.push(...middle);
  for (let offset = 0; offset < suffix; offset++) {
    rows.push({ left: left[leftEnd + offset], right: right[rightEnd + offset], changed: false });
  }
  return {
    rows,
    bounded: false,
    added: middle.filter(row => row.changed && row.right !== undefined).length,
    removed: middle.filter(row => row.changed && row.left !== undefined).length,
  };
}
