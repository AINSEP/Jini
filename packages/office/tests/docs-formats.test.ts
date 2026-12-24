import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { readDocxHtml, readWordText } from '@jini-ai/file-processor/read/docx';
import { docxExporter } from '@jini-ai/file-processor/write/docx';
import { pdfHtmlExporter } from '@jini-ai/file-processor/write/pdf/html';
import { bindDocx } from '../src/docs/docx.js';
import { bindPrint } from '../src/docs/print.js';

const { exportDocx, importWord } = bindDocx({ readDocxHtml, readWordText, docxExporter });
const exportPrint = bindPrint({ pdfHtmlExporter });

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pksAAAAASUVORK5CYII=';
const id = 'host-image-42';
const source = {
  title: 'Report & <Notes>',
  html: [
    '<div data-page-size="legal" data-orientation="landscape" data-page-margin="narrow"></div>',
    '<div data-page-region="header"><p>Repeating header</p></div>',
    '<div data-page-region="footer"><p>Repeating footer</p></div>',
    '<h1>Report</h1><p><strong>First</strong> <em>paragraph</em></p>',
    '<table><tr><td>Editable cell</td></tr></table>',
    '<span data-library-image="library-image:' + id + '" aria-label="Sample image"></span>',
    '<div data-page-break="true"></div><p>Second page</p>',
  ].join(''),
  loadImage: async (reference: string) => reference === id ? png : undefined,
};

it('retains editable Word formatting, page setup, regions, tables and embedded images', async () => {
  const file = await exportDocx(source);
  expect(file.name).toBe('Report & <Notes>.docx');
  const zip = await JSZip.loadAsync(file.bytes);
  const document = await zip.file('word/document.xml')!.async('string');
  expect(document).toMatch(/w:w="20160" w:h="12240" w:orient="landscape"/u);
  expect(document).toMatch(/w:type="page"/u);
  expect(document).toContain('Editable cell');
  const reopened = await importWord(file);
  expect(reopened).toMatchObject({ title: source.title });
  expect(reopened).toHaveProperty('html', expect.stringContaining('<strong>First</strong>'));
  expect(reopened).toHaveProperty('html', expect.stringContaining('<em>paragraph</em>'));
  expect(reopened).toHaveProperty('html', expect.stringContaining('data-page-size="legal"'));
  expect(reopened).toHaveProperty('html', expect.stringContaining('data-page-region="header">Repeating header</div>'));
  expect(reopened).toHaveProperty('html', expect.stringContaining('data-page-region="footer">Repeating footer</div>'));
  expect(reopened).toHaveProperty('html', expect.stringContaining('<td><p>Editable cell'));
  expect(reopened).toHaveProperty('html', expect.stringContaining(png));
  expect(reopened).toHaveProperty('html', expect.stringContaining('<div data-page-break="true"></div>'));
});

it('keeps every line of a header in the header through Word export and import', async () => {
  const header = '<div data-page-region="header">First line<br>Second line</div>';
  const file = await exportDocx({ title: 'Lines', html: header + '<p>Body text</p>' });
  const zip = await JSZip.loadAsync(file.bytes);
  const part = await zip.file('word/header1.xml')!.async('string');
  // The writer may emit the namespace with or without a prefix, so count by namespace and local name.
  const xml = new (new JSDOM('').window.DOMParser)().parseFromString(part, 'application/xml');
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const paragraphs = xml.getElementsByTagNameNS(word, 'p');
  expect(paragraphs).toHaveLength(1);
  const content = [...paragraphs[0]!.getElementsByTagNameNS(word, '*')]
    .filter((node) => node.localName === 't' || node.localName === 'br')
    .map((node) => node.localName === 'br' ? '\n' : node.textContent).join('');
  expect(content).toBe('First line\nSecond line');
  const reopened = await importWord(file);
  expect(reopened).toHaveProperty('html', expect.stringContaining('data-page-region="header">First line<br />Second line</div>'));
});

it('imports a binary legacy Word document', async () => {
  const bytes = await readFile(new URL('./fixtures/legacy-word/bilingual.doc', import.meta.url));
  const reopened = await importWord({ name: 'bilingual.doc', mimeType: 'application/msword', bytes });
  expect(reopened).toMatchObject({ title: 'bilingual' });
  expect(reopened).toHaveProperty('html', expect.stringMatching(/[\p{Script=Latin}]{3}.*[\p{Script=Arabic}\p{Script=Han}\p{Script=Cyrillic}]/su));
});

it('renders PDF and standalone downloads and maps format errors', async () => {
  const pdf = await exportPrint(source, 'pdf');
  expect(pdf.mimeType).toBe('application/pdf');
  expect(new TextDecoder().decode(pdf.bytes.subarray(0, 5))).toBe('%PDF-');
  const html = new TextDecoder().decode((await exportPrint(source, 'html')).bytes);
  expect(html).toContain('<title>Report &amp; &lt;Notes&gt;</title>');
  expect(html).toContain(png);
  const md = new TextDecoder().decode((await exportPrint(source, 'md')).bytes);
  expect(md).toContain('# Report');
  await expect(importWord({ name: 'invalid.docx', mimeType: '', bytes: new Uint8Array(4) })).rejects.toMatchObject({ code: 'bad-format' });
  await expect(exportDocx({ ...source, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'cancelled' });
});

it('imports Markdown as formatted HTML and plain text as literal paragraphs', async () => {
  const bytes = new TextEncoder().encode('# Plan\n<b>raw</b>');
  const markdown = await importWord({ name: 'Plan.MD', mimeType: 'text/markdown', bytes });
  expect(markdown).toMatchObject({ title: 'Plan', html: expect.stringContaining('<h1>Plan</h1>') });
  await expect(importWord({ name: 'Notes.txt', mimeType: 'text/plain', bytes }))
    .resolves.toEqual({ title: 'Notes', html: '<p># Plan</p><p>&lt;b&gt;raw&lt;/b&gt;</p>' });
  await expect(importWord({ name: 'bad.txt', mimeType: 'text/plain', bytes: new Uint8Array([0xff]) }))
    .rejects.toMatchObject({ code: 'bad-format' });
});
