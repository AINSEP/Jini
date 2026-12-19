import { PDFBool, PDFDocument, PDFForm, PDFName, type PDFObject } from 'pdf-lib';

export function fieldWidgets(pdf: PDFDocument, form: PDFForm): Set<PDFObject> {
  const widgets = new Set<PDFObject>();
  for (const field of form.getFields()) {
    for (const { dict } of field.acroField.getWidgets()) {
      widgets.add(dict);
      const ref = pdf.context.getObjectRef(dict);
      if (ref) widgets.add(ref);
    }
  }
  return widgets;
}

export function hasAcroFormFallback(pdf: PDFDocument, form: PDFForm): boolean {
  // When the file requires XFA rendering, any AcroForm widgets are an inactive representation.
  if (pdf.catalog.lookup(PDFName.of('NeedsRendering')) === PDFBool.True) return false;
  const widgets = fieldWidgets(pdf, form);
  return pdf.getPages().some(page => page.node.Annots()?.asArray().some(annotation => widgets.has(annotation)));
}

export async function requiresXfaRendering(bytes: Uint8Array): Promise<boolean> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const acro = pdf.catalog.getAcroForm();
  if (!acro) return false;
  const form = PDFForm.of(acro, pdf);
  return form.hasXFA() && !hasAcroFormFallback(pdf, form);
}
