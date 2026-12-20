import type { CsvDelimiter } from './contracts.js';

export const csvDelimiters = [',', ';', '\t', '|'] as const satisfies readonly CsvDelimiter[];

export function isCsvDelimiter(value: unknown): value is CsvDelimiter {
  return csvDelimiters.some(delimiter => delimiter === value);
}

function* csvSeparatorCounts(text: string): Generator<number[]> {
  let counts = [0, 0, 0, 0];
  let nonEmpty = false;
  // Delimiters in quoted labels are field content.
  // Consume quoted fields as one token, including escaped quotes and embedded line breaks.
  const tokens = /(?<![^,;|\t\r\n])"(?:[^"]|"")*(?:"|$)|\r\n|[\r\n,;|\t]|[^"\r\n,;|\t]+|"/g;
  for (const [token] of text.replace(/^\uFEFF/, '').matchAll(tokens)) {
    if (/^[\r\n]/.test(token)) {
      // Blank lines provide no evidence about the table's width.
      if (nonEmpty) yield counts;
      counts = [0, 0, 0, 0];
      nonEmpty = false;
      continue;
    }
    const index = csvDelimiters.findIndex(delimiter => delimiter === token);
    if (index !== -1) counts[index] = (counts[index] ?? 0) + 1;
    nonEmpty ||= index !== -1 || token.trim() !== '';
  }
  if (nonEmpty) yield counts;
}

export function detectCsvDelimiter(text: string): CsvDelimiter {
  const rows: number[][] = [];
  for (const counts of csvSeparatorCounts(text)) {
    rows.push(counts);
    // Match the dialect from the beginning without scanning a large CSV twice.
    if (rows.length === 5) break;
  }
  let best: CsvDelimiter = ',';
  let bestScore = 0;
  for (const [index, delimiter] of csvDelimiters.entries()) {
    const widths = rows.map(row => row[index] ?? 0);
    const width = widths.find(count => count > 0) ?? 0;
    // Prefer recurring positive widths. One sampled row can still identify a header-only file.
    const score = widths.filter(count => count > 0 && count === width).length;
    if (score <= bestScore) continue;
    best = delimiter;
    bestScore = score;
  }
  return best;
}
