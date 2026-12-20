import { loadEngine } from '../base/optional-engine.js';

/** Remove the document information dictionary and XMP streams while retaining page content. */
export async function stripPdfMetadata({ bytes }: { bytes: Uint8Array }, _optional = {}): Promise<Uint8Array> {
  const { PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } = await loadEngine(() => import('pdf-lib'), 'pdf-lib');
  const metadata = PDFName.of('Metadata');
  const type = PDFName.of('Type');
  const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const { context } = document;
  const info = context.trailerInfo.Info;
  delete context.trailerInfo.Info;
  // Removing the trailer reference alone leaves the previous information in the serialized objects.
  if (info instanceof PDFRef) context.delete(info);
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    const dictionary = object instanceof PDFStream ? object.dict : object;
    // XMP can belong to an image or page as well as the document catalog.
    if (!(dictionary instanceof PDFDict)) continue;
    dictionary.delete(metadata);
    if (dictionary.get(type) === metadata && object instanceof PDFStream) context.delete(ref);
  }
  return document.save({ updateFieldAppearances: false });
}
