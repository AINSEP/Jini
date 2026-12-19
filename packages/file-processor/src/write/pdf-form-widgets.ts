import { PDFDict, PDFHexString, PDFName, PDFRadioGroup, PDFString, type PDFDocument, type PDFForm } from 'pdf-lib';
import { describeField } from './pdf-form-fields.js';
import { locatePdfWidget, pdfWidgetPageIndex } from './pdf-signing-geometry.js';

function dictionaryText(dict: PDFDict, key: string): string | undefined {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText().replace(/\s+/gu, ' ').trim() || undefined : undefined;
}

function widgetTooltip(start: PDFDict): string | undefined {
  const visited = new Set<PDFDict>();
  let dict: PDFDict | undefined = start;
  while (dict && !visited.has(dict)) {
    visited.add(dict);
    const label = dictionaryText(dict, 'TU');
    if (label) return label;
    const parent: unknown = dict.lookup(PDFName.of('Parent'));
    dict = parent instanceof PDFDict ? parent : undefined;
  }
}

export function formWidgetDetails(pdf: PDFDocument, form: PDFForm | undefined) {
  const index = pdfWidgetPageIndex(pdf);
  const fields = form?.getFields().map(field => {
    const info = describeField(field);
    const label = widgetTooltip(field.acroField.dict);
    const exports = field instanceof PDFRadioGroup ? field.acroField.getExportValues() : undefined;
    const widgets = field.acroField.getWidgets().flatMap((widget, position) => {
      // Invisible, hidden and NoView widgets have no interactive coordinates.
      if (widget.getFlags() & (1 | 2 | 32)) return [];
      const rect = locatePdfWidget(widget, index);
      if (!rect) return [];
      const option = info.type === 'radio' ? (exports?.[position] ?? widget.getOnValue())?.decodeText() : undefined;
      return [{ ...rect, option, label: widgetTooltip(widget.dict) ?? label }];
    });
    return { ...info, label, alternateName: dictionaryText(field.acroField.dict, 'Alt'), widgets };
  }) ?? [];
  return { fields, pageSizes: index.pages.map(({ geometry: { width, height } }) => ({ width, height })) };
}
