export type OcrWord = { text: string; confidence?: number; left: number; top: number; right: number; bottom: number };
export type OcrLine = { text: string; words: OcrWord[] };

export type PdfRaster = { bytes: Uint8Array; width: number; height: number };
export type PdfRasterDocument = {
  pageCount: number;
  raster(input: { page: number; longEdge?: number; format?: 'png' | 'jpeg' }): Promise<PdfRaster>;
  close(): Promise<unknown>;
};
export type PdfRasterOpener = (input: { bytes: Uint8Array }) => Promise<PdfRasterDocument>;
export type PdfOcrSession = { recognize(raster: PdfRaster): Promise<OcrLine[]>; close(): Promise<unknown> | unknown };
export type PdfOcrStarter = (input: { signal: AbortSignal }) => PdfOcrSession;

export type PdfOcrSkip = { page: number; reason: 'limit' | 'timeout' | 'failed' };
export type PdfOcrOutcome = { pages: { page: number; words: OcrWord[] }[]; skipped: PdfOcrSkip[] };
export type PdfPageImage = { png: Uint8Array; width: number; height: number; pageCount: number };

/** Renders PDF pages for the assistant to see and reads image-only pages with OCR. */
export type PdfPageReader = {
  image(input: { bytes: Uint8Array; page: number; longEdge?: number }): Promise<PdfPageImage | { outOfRange: true; pageCount: number }>;
  ocr(input: { bytes: Uint8Array; pages: readonly number[]; signal?: AbortSignal | undefined }): Promise<PdfOcrOutcome>;
};
