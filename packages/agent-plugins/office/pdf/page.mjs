export async function loadPdfPage(options) {
  const { createPdfPageAdapter } = await import('./ui/pdf.bundle.mjs');
  return createPdfPageAdapter(options);
}

/** One PDF without the Library list: `mountPdfFile` for any host, `PdfFile` for a React host. */
export async function loadPdfFile() {
  const { PdfFile, mountPdfFile, createPdfBridge } = await import('./ui/pdf.bundle.mjs');
  return { PdfFile, mountPdfFile, createPdfBridge };
}

export default Object.freeze({
  piece: 'pdf',
  title: 'PDF',
  views: Object.freeze(["list", "viewer", "signing"]),
});
