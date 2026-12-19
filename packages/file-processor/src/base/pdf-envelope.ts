const text = new TextDecoder();
const encryptionEntry = /\/Encrypt[\t \r\n]+(?:\d+[\t \r\n]+\d+[\t \r\n]+R\b|<<)/u;

function lastXref(bytes: Uint8Array): number | undefined {
  const header = text.decode(bytes.subarray(0, 1024));
  const trailer = text.decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const match = /startxref[\t \r\n]+(\d+)[\t \r\n]+%%EOF[\t \r\n\0]*$/u.exec(trailer);
  if (/%PDF-\d\.\d/u.test(header) && match) return Number(match[1]);
}

/** Reject incomplete files before a tolerant parser attempts to repair their object tree. */
export function hasPdfEnvelope(bytes: Uint8Array): boolean {
  return lastXref(bytes) !== undefined;
}

/** Detect an encryption marker in the trailer without decoding encrypted PDF objects. */
export function hasPdfEncryptionTrailer(bytes: Uint8Array): boolean {
  const offset = lastXref(bytes);
  if (offset === undefined || offset >= bytes.length) return false;
  const marker = text.decode(bytes.subarray(offset, offset + 128));
  // PDF 1.5 and later can put trailer entries directly in the cross-reference stream.
  if (/^\d+\s+\d+\s+obj\s*<</u.test(marker)) {
    const prefix = text.decode(bytes.subarray(offset, offset + 65_536));
    const dictionary = prefix.split(/[\r\n]stream(?:\r\n|\r|\n)/u, 1)[0] ?? '';
    return /\/Type\s*\/XRef\b/u.test(dictionary) && encryptionEntry.test(dictionary);
  }
  if (!/^xref\b/u.test(marker)) return false;
  const tail = text.decode(bytes.subarray(Math.max(offset, bytes.length - 65_536)));
  const position = tail.lastIndexOf('trailer');
  return position >= 0 && encryptionEntry.test(tail.slice(position, tail.lastIndexOf('startxref')));
}
