/** @file Unicode encoding detection for text files. A leaf module with no imports. */

export type UnicodeTextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

/**
 * Reads the byte order mark that UTF-16 files start with. Spreadsheet apps and ad platforms export
 * delimited files this way. Text without a UTF-16 mark is reported as UTF-8, so pass the result to
 * a fatal `TextDecoder` when invalid bytes must be refused.
 * @complexity O(1): inspects two bytes.
 */
export function detectUnicodeEncoding({ bytes }: { bytes: Uint8Array }, _optional: Record<string, never> = {}): UnicodeTextEncoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}
