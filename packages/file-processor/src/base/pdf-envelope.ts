const text = new TextDecoder();

/** Reject incomplete files before a tolerant parser attempts to repair their object tree. */
export function hasPdfEnvelope(bytes: Uint8Array): boolean {
  const header = text.decode(bytes.subarray(0, 1024));
  const trailer = text.decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  return /%PDF-\d\.\d/u.test(header) && /startxref[\t \r\n]+\d+[\t \r\n]+%%EOF[\t \r\n\0]*$/u.test(trailer);
}
