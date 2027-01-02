/**
 * PDF.js options for reading text from an untrusted PDF: no evaluated code, no XFA forms, and no external
 * font or Wasm fetches. PDF.js 6 removed `isEvalSupported` and never evaluates; older copies still read it.
 */
export const PDF_TEXT_OPTIONS = Object.freeze({
  isEvalSupported: false, enableXfa: false, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, useWasm: false,
});
