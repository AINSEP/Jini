import { PDFDict, PDFHexString, PDFName, PDFRadioGroup, PDFString, type PDFDocument, type PDFForm, type PDFWidgetAnnotation } from 'pdf-lib';
import { describeField } from './pdf-lib-fields.js';
import { pageGeometry, signingRect } from './signing-geometry.js';
import type { PdfFormWidget } from '../index.js';

function name(dict: PDFDict | undefined, key: string) {
  const value = dict?.lookup(PDFName.of(key));
  return value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText().replace(/\s+/gu, ' ').trim() || undefined : undefined;
}

function tooltip(dict: PDFDict | undefined): string | undefined {
  const visited = new Set<PDFDict>();
  while (dict && !visited.has(dict)) {
    visited.add(dict);
    const label = name(dict, 'TU');
    if (label) return label;
    const parent = dict.lookup(PDFName.of('Parent'));
    dict = parent instanceof PDFDict ? parent : undefined;
  }
}

export function inspectFormWidgets(doc: PDFDocument, form?: PDFForm) {
  const pages = doc.getPages().map((page, i) => ({ ref: page.ref, page: i + 1, geometry: pageGeometry(page), annots: page.node.Annots() }));
  const byRef = new Map(pages.map((page) => [page.ref, page]));
  const byAnnotation = new Map<PDFDict, typeof pages[number]>();
  for (const page of pages) {
    for (const ref of page.annots?.asArray() ?? []) {
      const object = doc.context.lookup(ref);
      if (object instanceof PDFDict) byAnnotation.set(object, page);
    }
  }
  const targetPage = (widget: PDFWidgetAnnotation) => {
    const ref = widget.P();
    return (ref && byRef.get(ref)) ?? byAnnotation.get(widget.dict);
  };
  const fields = form?.getFields().map((field) => {
    const info = describeField({ field });
    const label = tooltip(field.acroField.dict);
    const exports = field instanceof PDFRadioGroup ? field.acroField.getExportValues() : undefined;
    const widgets = field.acroField.getWidgets().flatMap((widget, index): PdfFormWidget[] => {
      // Invisible, hidden, and NoView annotations aren't interactive on screen.
      if (widget.getFlags() & (1 | 2 | 32)) return [];
      const target = targetPage(widget);
      if (!target) return [];
      const { x, y, width, height } = widget.getRectangle();
      const { toScreen } = target.geometry;
      const rect = signingRect({ first: toScreen(x, y), second: toScreen(x + width, y + height) });
      if (!rect) return [];
      const option = info.type === 'radio' ? (exports?.[index] ?? widget.getOnValue())?.decodeText() : undefined;
      return [{ ...rect, page: target.page, label: tooltip(widget.dict) ?? label, option }];
    });
    return { ...info, label, alternateName: name(field.acroField.dict, 'Alt'), widgets };
  }) ?? [];
  return { fields, pageSizes: pages.map(({ geometry: { width, height } }) => ({ width, height })) };
}
