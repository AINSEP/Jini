import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import { resolveLimits } from '../src/base/limits.js';
import { pdfExtractor } from '../src/read/pdf.js';
import { docxExporter } from '../src/write/docx.js';
import { pdfHtmlExporter } from '../src/write/pdf-html.js';

const pagedHtml = [
  '<div data-page-size="legal" data-orientation="landscape" data-page-margin="narrow"></div>',
  '<div data-page-region="header"><p>Repeating header</p></div>',
  '<div data-page-region="footer"><p>Repeating footer</p></div>',
  '<p data-paragraph-style="title">First page</p>',
  '<div data-page-break="true"></div>',
  '<p><strong>Second page</strong></p>',
].join('');

it('exports Word page geometry, explicit breaks, and separate repeating regions', async () => {
  const { bytes } = await docxExporter.write({ document: { html: pagedHtml }, limits: {} });
  const zip = await JSZip.loadAsync(bytes);
  const document = await zip.file('word/document.xml')!.async('string');
  expect(document).toContain('w:w="20160" w:h="12240" w:orient="landscape"');
  expect(document).toMatch(/<w:pgMar[^>]*w:top="560"[^>]*w:right="560"[^>]*w:bottom="560"[^>]*w:left="560"/u);
  expect(document).toMatch(/First page[\s\S]*w:type="page"[\s\S]*Second page/u);
  expect(document).not.toMatch(/Repeating (?:header|footer)/u);
  expect(document).toMatch(/<w:headerReference /u);
  expect(document).toMatch(/<w:footerReference /u);
  expect(await zip.file('word/header1.xml')!.async('string')).toContain('Repeating header');
  expect(await zip.file('word/footer1.xml')!.async('string')).toContain('Repeating footer');
});

it('lays out selectable rich PDF text on landscape pages with repeating regions', async () => {
  const { bytes, mime } = await pdfHtmlExporter.write({ document: { html: pagedHtml, title: 'Paged report' }, limits: {} });
  const pdf = await PDFDocument.load(bytes);
  await expect(pdfHtmlExporter.write({ document: { html: pagedHtml }, limits: { maxPages: 1 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'The PDF contains too many pages.' });
  expect(mime).toBe('application/pdf');
  expect(pdf.getTitle()).toBe('Paged report');
  expect(pdf.getPages().map(page => page.getSize())).toEqual([{ width: 1008, height: 612 }, { width: 1008, height: 612 }]);
  const extracted = await pdfExtractor.extract({ bytes, name: 'paged.pdf', limits: resolveLimits({}) });
  expect(extracted).toMatchObject({
    kind: 'pages',
    pages: [
      'First page\nRepeating header\nRepeating footer',
      'Second page\nRepeating header\nRepeating footer',
    ],
  });
});

it('accepts explicit paper and edge margins, and refuses a page with no content area', async () => {
  const { bytes } = await pdfHtmlExporter.write({
    document: { html: '<p>Body</p>', page: { size: 'a4', margins: { top: 28, left: 74, bottom: 12, right: 17 } } }, limits: {},
  });
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPage(0).getSize()).toEqual({ width: 595.3, height: 841.9 });
  await expect(pdfHtmlExporter.write({ document: { html: '<p>Body</p>', page: { margins: 400 } }, limits: {} }))
    .rejects.toMatchObject({ code: 'denied', message: 'Page margins must leave a positive content area.' });
});
