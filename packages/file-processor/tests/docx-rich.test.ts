import { Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { expect, it, vi } from 'vitest';
import { readDocxHtml } from '../src/read/docx.js';
import { docxExporter } from '../src/write/docx.js';

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pksAAAAASUVORK5CYII=';
const picture = `<img src="data:image/png;base64,${pixel}" alt="A sample">`;

it('round-trips rich editor HTML as an editable Word document with styled text, lists, a table, and an image', async () => {
  const { bytes } = await docxExporter.write({ document: { html: [
    '<h1>Quarterly notes</h1><p><strong><em>Update</em></strong><u>Underline</u>',
    '<span style="font-family: Georgia; font-size: 18pt">Styled</span></p>',
    '<ul><li>Action</li></ul><ol><li>Decision</li><li>Owner</li></ol>',
    '<table><tr><td>Name</td><td>Status</td></tr><tr><td>Test</td><td>Done</td></tr></table>',
    `<p>${picture}</p>`,
  ].join(''), title: 'Quarterly notes' }, limits: {} });

  const html = await readDocxHtml({ bytes });
  expect(html).toContain('<h1>Quarterly notes</h1>');
  expect(html).toMatch(/<strong><em>Update<\/em><\/strong>|<em><strong>Update<\/strong><\/em>/u);
  expect(html).toContain('<u>Underline</u>');
  expect(html).toContain('<span style="font-family: Georgia; font-size: 18pt">Styled</span>');
  expect(html).toContain('<ul><li>Action</li></ul>');
  expect(html).toContain('<ol><li>Decision</li><li>Owner</li></ol>');
  expect(html).toContain('<table><tbody><tr><td><p>Name</p></td><td><p>Status</p></td></tr><tr><td><p>Test</p></td><td><p>Done</p></td></tr></tbody></table>');
  expect(html).toContain(`<img alt="A sample" src="data:image/png;base64,${pixel}">`);
});

it('disables embedded DOCX style maps that can omit the document body', async () => {
  const original = await docxExporter.write({ document: [{ kind: 'paragraph', text: 'Visible' }], limits: {} });
  const embedded = await mammoth.embedStyleMap({ buffer: Buffer.from(original.bytes) }, 'p => !');
  expect(await readDocxHtml({ bytes: embedded.toBuffer() })).toBe('<p>Visible</p>');
});

it('strips unsafe or remote image sources and active CSS before calling the Word encoder', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected outbound image fetch'));
  try {
    const html = [
      '<p style="font-size: 18pt; background-image:url(https://example.invalid/style)">Visible</p>',
      '<img src="https://example.invalid/remote"><img src="file:///unsafe">',
      '<img src="data:image/png;base64,PGh0bWw+"><svg onload="alert(1)"></svg>',
      '<script>omitted</script><a href="https://example.invalid/link">Label</a>',
    ].join('');
    const { bytes } = await docxExporter.write({ document: { html }, limits: {} });
    expect(fetch).not.toHaveBeenCalled();
    const zip = await JSZip.loadAsync(bytes);
    const relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
    expect(relationships).not.toMatch(/example\.invalid\/(?:style|remote)|file:/u);
    expect(Object.keys(zip.files).filter(path => path.startsWith('word/media/') && !path.endsWith('/'))).toEqual([]);
    const imported = await readDocxHtml({ bytes });
    expect(imported).toContain('Visible');
    expect(imported).not.toMatch(/omitted|background-image/);
  } finally {
    fetch.mockRestore();
  }
});

it('keeps web links and rgb colors in an exported document and drops script links', async () => {
  const html = '<p><a href="https://example.invalid/link">Web</a><a href="mailto:someone@example.invalid">Mail</a>'
    + '<a href="javascript:alert(1)">Script</a><span style="color: rgb(207, 63, 73)">Red</span></p>';
  const { bytes } = await docxExporter.write({ document: { html }, limits: {} });
  const zip = await JSZip.loadAsync(bytes);
  const relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
  expect(relationships).toContain('https://example.invalid/link');
  expect(relationships).toContain('mailto:someone@example.invalid');
  expect(relationships).not.toContain('javascript:');
  expect(await zip.file('word/document.xml')!.async('string')).toMatch(/cf3f49/iu);
});

it('removes an unsafe hyperlink supplied directly in Word relationships', async () => {
  const { bytes } = await docxExporter.write({ document: [{ kind: 'paragraph', text: 'Visible' }], limits: {} });
  const zip = await JSZip.loadAsync(bytes);
  const doc = await zip.file('word/document.xml')!.async('string');
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  zip.file('word/document.xml', doc.replace('<w:r><w:t xml:space="preserve">Visible</w:t></w:r>',
    '<w:hyperlink r:id="rIdUnsafe"><w:r><w:t>Visible</w:t></w:r></w:hyperlink>'));
  zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>',
    '<Relationship Id="rIdUnsafe" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>'));
  expect(await readDocxHtml({ bytes: await zip.generateAsync({ type: 'nodebuffer' }) })).toBe('<p><a>Visible</a></p>');
});

it('bounds rich Word read input and expanded archive before parsing', async () => {
  const { bytes } = await docxExporter.write({ document: { html: '<p>Visible</p>' }, limits: {} });
  await expect(readDocxHtml({ bytes, limits: { maxInputBytes: 8 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'The Office file exceeds the input byte limit.' });
  await expect(readDocxHtml({ bytes, limits: { maxExpandedBytes: 32 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'The Office archive exceeds the expanded byte limit.' });
});

it('bounds rich Word read output including duplicate references to the same image', async () => {
  const text = await docxExporter.write({ document: { html: '<p>éééé</p>' }, limits: {} });
  await expect(readDocxHtml({ bytes: text.bytes, limits: { maxOutputBytes: 8 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'Word HTML exceeds the output byte limit.' });
  const images = await docxExporter.write({ document: { html: `<p>${picture}${picture}</p>` }, limits: {} });
  await expect(readDocxHtml({ bytes: images.bytes, limits: { maxOutputBytes: pixel.length } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'Word HTML images exceed the output byte limit.' });
});

it('bounds distinct font styles before Mammoth scans them for every run', async () => {
  const children = Array.from({ length: 257 }, (_, index) => new TextRun({ text: 'a', font: 'Georgia', size: index + 2 }));
  const doc = new Document({ sections: [{ children: [new Paragraph({ children })] }] });
  await expect(readDocxHtml({ bytes: await Packer.toBuffer(doc) }))
    .rejects.toMatchObject({ code: 'too_large', message: 'The Word document contains too many distinct run styles.' });
});

it('supports editor-sized run sets and a separate HTML character limit', async () => {
  const paragraphs = Array.from({ length: 257 }, (_, i) => `<p><span style="font-family: Font ${i}">word</span></p>`).join('');
  const { bytes } = await docxExporter.write({ document: { html: paragraphs }, limits: {} });
  const html = await readDocxHtml({ bytes, html: { maxRunStyles: 257 } });
  expect(html.match(/<span style="font-family:/gu)).toHaveLength(257);
  expect(html).toContain('<span style="font-family: Font 256">word</span>');
  const smaller = await docxExporter.write({ document: { html: '<p>Café</p>' }, limits: {} });
  await expect(readDocxHtml({ bytes: smaller.bytes, html: { maxHtmlCharacters: 11 } })).resolves.toBe('<p>Café</p>');
  await expect(readDocxHtml({ bytes: smaller.bytes, html: { maxHtmlCharacters: 10 } }))
    .rejects.toMatchObject({ code: 'too_large', message: 'Word HTML exceeds the character limit.' });
});

it('can leave decoding of declared raster data to the editor', async () => {
  const { bytes } = await docxExporter.write({
    document: { html: `<p><img src="data:image/png;base64,${pixel}" alt="Raster"></p>` }, limits: {},
  });
  const zip = await JSZip.loadAsync(bytes);
  const name = Object.keys(zip.files).find(path => /^word\/media\/.*\.png$/u.test(path))!;
  zip.file(name, 'fallback raster bytes');
  const original = await zip.generateAsync({ type: 'uint8array' });
  expect(await readDocxHtml({ bytes: original })).toBe('<p></p>');
  expect(await readDocxHtml({ bytes: original, html: { rasterValidation: 'declared-type' } }))
    .toContain('src="data:image/png;base64,ZmFsbGJhY2sgcmFzdGVyIGJ5dGVz"');
});

it.each([
  { html: '<p>é</p>', limits: { maxInputBytes: 8 }, message: 'The Word HTML source exceeds the input byte limit.' },
  { html: '<p>first</p><p>second</p>', limits: { maxBlocks: 1 }, message: 'The Word HTML contains too many blocks.' },
  { html: '<p>Paragraph</p>', limits: { maxOutputBytes: 8 }, message: 'The encoded Word document exceeds the output byte limit.' },
  { html: '<span>'.repeat(65) + 'text' + '</span>'.repeat(65), limits: {}, message: 'The Word HTML is nested too deeply.' },
  { html: '<span></span>'.repeat(4097), limits: {}, message: 'The Word HTML contains too many sibling nodes.' },
  { html: `<div>${'<span></span>'.repeat(1000)}</div>`.repeat(51), limits: {}, message: 'The Word HTML contains too many nodes.' },
  { html: `<table><tr>${'<td colspan="99"></td>'.repeat(102)}</tr></table>`, limits: {}, message: 'The Word HTML contains too many table cells.' },
])('bounds hostile HTML on write: $message', async ({ html, limits, message }) => {
  await expect(docxExporter.write({ document: { html }, limits })).rejects.toMatchObject({ code: 'too_large', message });
});
