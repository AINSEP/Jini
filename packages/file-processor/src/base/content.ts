import { redactSecrets } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { detectUnicodeEncoding } from '@jini-ai/core/text';
import { imageSize } from 'image-size';
import { FileProcessingError, type FileContent, type FileReadLimits } from './contracts.js';
import { nextPage, requireWithin } from './limits.js';

export function redactText(text: string): string {
  return redactSecrets({ input: text });
}

function redactRows(rows: readonly (readonly string[])[]): readonly (readonly string[])[] {
  return rows.map(row => row.map(redactText));
}

export function decodeText(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder(detectUnicodeEncoding({ bytes }), { fatal: true }).decode(bytes);
    return /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

function takeLines({ lines, offset, limits }: { lines: readonly string[]; offset: number; limits: FileReadLimits }): string[] {
  const picked: string[] = [];
  // Reserve the JSON framing and cursor so the selected page fits the actual tool payload.
  let bytes = jsonByteLength({ kind: 'text', text: '', nextCursor: String(lines.length) });
  for (const line of lines.slice(offset, offset + limits.maxLines)) {
    bytes += jsonByteLength(line) - 2 + (picked.length === 0 ? 0 : 2);
    if (bytes > limits.maxOutputBytes) break;
    picked.push(line);
  }
  if (!picked.length && offset < lines.length) {
    throw new FileProcessingError({ code: 'too_large', message: 'A single text line exceeds the output byte limit.' });
  }
  return picked;
}

export function pageText({ text, offset, limits, maskText = true }: { text: string; offset: number; limits: FileReadLimits; maskText?: boolean }): Extract<FileContent, { kind: 'text' }> {
  // Redact the whole string before slicing so multiline credentials cannot be exposed at a page seam.
  const lines = (maskText ? redactText(text) : text).split('\n');
  const page = takeLines({ lines, offset, limits });
  return { kind: 'text', text: page.join('\n'), ...nextPage({ offset, returned: page.length, total: lines.length }) };
}

function sniffDimensions(bytes: Uint8Array): ReturnType<typeof imageSize> | undefined {
  // Some valid formats store dimensions beyond the sniff window. The image prompt path owns decoding.
  return orFallbackSync<ReturnType<typeof imageSize> | undefined>({ work: () => imageSize(bytes.subarray(0, 256 * 1024)),
    fallback: undefined, step: 'file-processor image header dimensions' });
}

export function imageMetadata(bytes: Uint8Array): Extract<FileContent, { kind: 'image' }> {
  const dimensions = sniffDimensions(bytes);
  return dimensions === undefined ? { kind: 'image' }
    : { kind: 'image', width: dimensions.width, height: dimensions.height };
}

export function svgMetadata(bytes: Uint8Array): Extract<FileContent, { kind: 'image' }> | undefined {
  const dimensions = sniffDimensions(bytes);
  if (dimensions?.type !== 'svg') return undefined;
  return { kind: 'image', width: dimensions.width, height: dimensions.height };
}

type Table = { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] };

function checkTable({ header, rows }: Table, limits: FileReadLimits): void {
  requireWithin({ count: rows.length, max: limits.maxRows, message: 'The extractor returned too many rows.' });
  for (const columns of [header, ...rows]) {
    requireWithin({ count: columns.length, max: limits.maxColumns, message: 'A table row has too many columns.' });
  }
}

function cleanTable<T extends Table>(table: T, limits: FileReadLimits, raw: boolean): T {
  checkTable(table, limits);
  // Trusted imports need original cell values, but still observe the same table limits.
  if (raw) return table;
  return { ...table, header: table.header.map(redactText), rows: redactRows(table.rows) };
}

export function boundContent({ content, limits, rawCells = false, maskText = true }: {
  content: FileContent; limits: FileReadLimits; rawCells?: boolean; maskText?: boolean;
}): FileContent {
  if (content.kind === 'pages') {
    requireWithin({ count: content.pages.length, max: limits.maxPages, message: 'The extractor returned too many pages.' });
    return { ...content, pages: content.pages.map(redactText) };
  }
  if (content.kind === 'workbook') {
    requireWithin({ count: content.sheets.length, max: limits.maxSheets, message: 'The extractor returned too many sheets.' });
    return { ...content, sheets: content.sheets.map(sheet => ({
      ...cleanTable(sheet, limits, rawCells), name: redactText(sheet.name),
    })) };
  }
  if (content.kind === 'csv') return cleanTable(content, limits, rawCells);
  if (content.kind === 'text') {
    const text = maskText ? redactText(content.text) : content.text;
    requireWithin({ count: text.split('\n').length, max: limits.maxLines, message: 'The extractor returned too many text lines.' });
    return { ...content, text };
  }
  return content;
}

export function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

export function checkOutput({ content, limits }: { content: FileContent; limits: FileReadLimits }): void {
  requireWithin({ count: jsonByteLength(content), max: limits.maxOutputBytes,
    message: 'The extracted content exceeds the output byte limit.' });
}
