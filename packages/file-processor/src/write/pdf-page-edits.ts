import { PDFForm, PDFName, degrees, type PDFDocument, type PDFPage } from 'pdf-lib';
import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';
import { savePdf, graphicFrame, embedImage, mime, type PdfFrame } from './pdf-write-primitives.js';
import { loadEditablePdf, prepareAcroForm } from './pdf-forms.js';
import { selectedIndices } from './pdf-merge.js';

export type PdfPageChange =
  | { readonly kind: 'rotate'; readonly pages: readonly number[]; readonly degrees: number }
  | { readonly kind: 'reorder' | 'delete'; readonly pages: readonly number[] }
  | { readonly kind: 'image'; readonly page: number; readonly image: EmbeddedImage & PdfFrame };

function reorderPages(pdf: PDFDocument, order: readonly number[]): void {
  const pages = pdf.getPages();
  // When a leaf moves to the root, the original parent may no longer supply inherited attributes.
  for (const { node } of pages) {
    for (const name of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
      const key = PDFName.of(name);
      const value = node.getInheritableAttribute(key);
      if (value) node.set(key, value);
    }
  }
  for (let index = pages.length - 1; index >= 0; index--) pdf.removePage(index);
  for (const index of order) pdf.addPage(pages[index]!);
}

function prunePageWidgets(pdf: PDFDocument, deleted: readonly PDFPage[]): void {
  const acro = pdf.catalog.getAcroForm();
  if (!acro) return;
  const pageRefs = new Set(deleted.map(page => page.ref));
  const annotations = new Set(deleted.flatMap(page => page.node.Annots()?.asArray() ?? []));
  for (const { acroField } of PDFForm.of(acro, pdf).getFields()) {
    const widgets = acroField.getWidgets();
    const removed = widgets.flatMap((widget, index) => {
      // Some widgets omit /P. Their page still owns them through its annotation array.
      const page = widget.P();
      const ref = pdf.context.getObjectRef(widget.dict);
      return (page && pageRefs.has(page)) || (ref && annotations.has(ref)) || annotations.has(widget.dict) ? [index] : [];
    });
    if (!removed.length) continue;
    // Unlink the field only when none of its widgets survive.
    if (removed.length === widgets.length) acro.removeField(acroField);
    else for (const index of removed.reverse()) acroField.removeWidget(index);
  }
}

function rotatePages(pdf: PDFDocument, indices: readonly number[], angle: number): void {
  if (![90, 180, 270, -90, -180, -270].includes(angle)) {
    throw new FileProcessingError({ code: 'denied', message: 'Use a quarter-turn rotation increment.' });
  }
  for (const index of indices) {
    const page = pdf.getPage(index);
    page.setRotation(degrees((page.getRotation().angle + angle + 360) % 360));
  }
}

async function applyPageChange(pdf: PDFDocument, change: PdfPageChange): Promise<void> {
  const count = pdf.getPageCount();
  const indices = selectedIndices(pdf, change.kind === 'image' ? [change.page] : change.pages, count);
  switch (change.kind) {
    case 'image': {
      const frame = graphicFrame(change.image);
      const image = await embedImage(pdf, change.image);
      pdf.getPage(indices[0]!).drawImage(image, frame);
      return;
    }
    case 'rotate':
      rotatePages(pdf, indices, change.degrees);
      return;
    case 'reorder':
      if (indices.length !== count) throw new FileProcessingError({ code: 'denied', message: 'Include every page when reordering.' });
      reorderPages(pdf, indices);
      return;
    case 'delete':
      if (indices.length === count) throw new FileProcessingError({ code: 'denied', message: 'Keep at least one PDF page.' });
      prunePageWidgets(pdf, indices.map(index => pdf.getPage(index)));
      for (const index of indices.sort((left, right) => right - left)) pdf.removePage(index);
  }
}

export async function editPdfPages(
  { bytes, change }: { bytes: Uint8Array; change: PdfPageChange },
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: change.kind === 'image' ? [bytes, change.image.bytes] : [bytes], budget });
  return writeBounded({ mime, format: 'edited PDF', budget, encode: async () => {
    const pdf = await loadEditablePdf(bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to edit.' });
    const acro = pdf.catalog.getAcroForm();
    if (acro) prepareAcroForm(pdf, PDFForm.of(acro, pdf));
    options.signal?.throwIfAborted();
    await applyPageChange(pdf, change);
    return savePdf({ pdf, emptyMessage: 'The edited PDF must contain at least one page.' });
  } }, options);
}
