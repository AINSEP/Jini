import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveLimits } from '../src/base/limits.js';
import { cleanDocxHtml } from '../src/read/docx-html.js';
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

describe('paged PDF output', () => {
  let exported: Awaited<ReturnType<typeof pdfHtmlExporter.write>>;

  beforeAll(async () => {
    exported = await pdfHtmlExporter.write({ document: { html: pagedHtml, title: 'Paged report' }, limits: {} });
  }, 5_000);

  it('lays out landscape pages with the requested dimensions and title', async () => {
    const pdf = await PDFDocument.load(exported.bytes);
    expect(exported.mime).toBe('application/pdf');
    expect(pdf.getTitle()).toBe('Paged report');
    expect(pdf.getPages().map(page => page.getSize())).toEqual([{ width: 1008, height: 612 }, { width: 1008, height: 612 }]);
  });

  it('keeps body text and each repeating region selectable', async () => {
    const extracted = await pdfExtractor.extract({ bytes: exported.bytes, name: 'paged.pdf', limits: resolveLimits({}) });
    expect(extracted).toMatchObject({
      kind: 'pages',
      pages: [
        'First page\nRepeating header\nRepeating footer',
        'Second page\nRepeating header\nRepeating footer',
      ],
    });
  });
});

it('refuses to truncate a PDF that exceeds the page limit', async () => {
  await expect(pdfHtmlExporter.write({ document: { html: pagedHtml }, limits: { maxPages: 1 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'The PDF contains too many pages.' });
});

it('moves the body so that every header and footer line prints, and marks a header too tall for the page', async () => {
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name} line ${index + 1}.`);
  const print = async (header: string[], footer: string[]) => {
    const page = { margins: 28, headerHtml: `<p>${header.join('<br>')}</p>`, footerHtml: `<p>${footer.join('<br>')}</p>` };
    const { bytes } = await pdfHtmlExporter.write({ document: { html: '<p>Body text</p>', page }, limits: {} });
    return JSON.stringify(await pdfExtractor.extract({ bytes, name: 'regions.pdf', limits: resolveLimits({}) }));
  };
  const all = [...lines('Header', 12), ...lines('Footer', 12)];
  const tall = await print(all.slice(0, 12), all.slice(12));
  for (const line of ['Body text', ...all]) expect(tall).toContain(line);
  expect(tall).not.toContain('fits on the page');

  const cut = await print(lines('Header', 200), ['Footer line 1.']);
  for (const text of ['Body text', 'Header line 1.', 'Footer line 1.', 'Not all of this header fits on the page.']) {
    expect(cut).toContain(text);
  }
  expect(cut).not.toContain('Header line 200.');
});

it('keeps the text inside columns and a table of contents, and drops a script inside them', async () => {
  const html = [
    '<nav data-document-contents="true" aria-label="Table of contents"><p>Contents entry</p></nav>',
    '<section data-columns="2"><p>Left column</p><p>Right column</p><script>hidden()</script></section>',
  ].join('');
  const word = await docxExporter.write({ document: { html }, limits: {} });
  const document = await (await JSZip.loadAsync(word.bytes)).file('word/document.xml')!.async('string');
  const pdf = await pdfHtmlExporter.write({ document: { html }, limits: {} });
  const extracted = await pdfExtractor.extract({ bytes: pdf.bytes, name: 'wrapped.pdf', limits: resolveLimits({}) });
  for (const output of [document, JSON.stringify(extracted)]) {
    expect(output).toContain('Contents entry');
    expect(output).toContain('Left column');
    expect(output).toContain('Right column');
    expect(output).not.toContain('hidden()');
  }
});

it('keeps the words inside elements the writers do not know, in order and once, and drops code', () => {
  const source = '<details><summary>One</summary>Two <kbd>three</kbd></details>'
    + '<x-card><table><caption><table><tr><td>Four</td></tr></table></caption><tr><td>Five</td></tr></table></x-card>'
    + '<script>hidden()</script><template>hidden()</template><select><option>hidden()</option></select>';
  expect(cleanDocxHtml({ source })).toBe('<div><div>One</div>Two three</div>'
    + '<div><table><tbody><tr><td>Four</td></tr></tbody></table></div><table><tbody><tr><td>Five</td></tr></tbody></table>');
});

it('prints checklist boxes, ticked and open, with a font that has them', async () => {
  const { bytes } = await pdfHtmlExporter.write({ document: { html: '<ul><li>\u2612 Packed</li><li>\u2610 Shipped</li></ul>' }, limits: {} });
  expect(Buffer.from(bytes).toString('latin1')).toContain('DejaVuSans');
  const extracted = JSON.stringify(await pdfExtractor.extract({ bytes, name: 'boxes.pdf', limits: resolveLimits({}) }));
  for (const text of ['\u2612', '\u2610', 'Packed', 'Shipped']) expect(extracted).toContain(text);
});

it('writes the boxes out when the box font is not installed', async () => {
  vi.resetModules();
  vi.doMock('../src/write/dejavu-font.js', () => ({
    readDejaVuFont: () => { throw Object.assign(new Error('absent'), { code: 'MISSING_OPTIONAL_PEER:dejavu-fonts-ttf' }); },
  }));
  try {
    const { pdfHtmlExporter: withoutFont } = await import('../src/write/pdf-html.js');
    const { bytes } = await withoutFont.write({ document: { html: '<p>\u2612 Packed</p><p>\u2610 Shipped</p>' }, limits: {} });
    const extracted = JSON.stringify(await pdfExtractor.extract({ bytes, name: 'boxes.pdf', limits: resolveLimits({}) }));
    expect(extracted).toContain('[x] Packed');
    expect(extracted).toContain('[ ] Shipped');
  } finally {
    vi.doUnmock('../src/write/dejavu-font.js');
    vi.resetModules();
  }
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
