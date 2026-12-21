export async function loadPdfPage(options) {
  const { createPdfPageAdapter } = await import('./ui/pdf.bundle.mjs');
  return createPdfPageAdapter(options);
}

export default Object.freeze({
  piece: 'pdf',
  title: 'PDF',
  views: Object.freeze(["list", "viewer", "signing"]),
});
