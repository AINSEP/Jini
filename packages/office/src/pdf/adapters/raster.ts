import { openPdfRaster as openProcessorPdfRaster } from '@jini-ai/file-processor/read/pdf-raster';

export type { PdfRasterOptions } from '@jini-ai/file-processor/read/pdf-raster';

export function openPdfRaster({ bytes }: { bytes: Uint8Array }) {
  // Document size is governed by the host at the document boundary.
  return openProcessorPdfRaster({ bytes, limits: {
    maxInputBytes: Number.MAX_SAFE_INTEGER,
    maxOutputBytes: Number.MAX_SAFE_INTEGER,
  } });
}
