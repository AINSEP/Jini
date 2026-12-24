import { expect, it } from 'vitest';
import { cleanDocument, fromMarkdown, patchDocument, readDocument, toMarkdown } from '../src/docs.js';
import type { DocumentContent } from '../src/docs.js';

const doc = (html: string): DocumentContent => ({ kind: 'Document', html });

it('numbers nested headings, replaces their parent section, and supports all insertion positions', () => {
  const source = doc(fromMarkdown('## Dispatch\n\nMail the proof.\n\n### Route\n\nSea only.\n\n## Archive\n\nKeep the red proof.'));
  expect(readDocument(source).sections).toEqual([
    { section: 1, heading: 'Dispatch', level: 2 },
    { section: 2, heading: 'Route', level: 3 },
    { section: 3, heading: 'Archive', level: 2 },
  ]);
  const revised = patchDocument(source, { op: 'doc.replace_section', section: 1, markdown: 'Ship the green proof.' });
  expect(revised.html).toMatch(/<h2>Dispatch<\/h2>\s*<p>Ship the green proof\.<\/p>/u);
  expect(revised.html).not.toMatch(/Mail the proof|Sea only|Route/u);
  expect(revised.html).toContain('<p>Keep the red proof.</p>');
  const headed = patchDocument(revised, { op: 'doc.replace_section', section: 1, markdown: '## Delivery\n\nCourier the proof.' });
  const first = patchDocument(headed, { op: 'doc.insert', afterSection: 0, markdown: 'Prefix' });
  const middle = patchDocument(first, { op: 'doc.insert', afterSection: 1, markdown: 'Packing note' });
  const last = patchDocument(middle, { op: 'doc.insert', markdown: 'Appendix' });
  expect(readDocument(last).text).toBe('Prefix\n\nDelivery\n\nCourier the proof.\n\nPacking note\n\nArchive\n\nKeep the red proof.\n\nAppendix');
  expect(() => patchDocument(last, { op: 'doc.insert', afterSection: 5, markdown: 'Missing' }))
    .toThrow(expect.objectContaining({ code: 'invalid-range', message: expect.stringContaining('no section 5') }));
});

it('replaces literals across marks and preserves near matches, other blocks and typed angle brackets', () => {
  const source = doc('<p><b>kiln-</b><i>blue </i>shift</p><p>kiln-blue supplies</p><p>kiln-blues stays</p>');
  const revised = patchDocument(source, { op: 'doc.replace_text', find: 'kiln-blue ', replace: 'kiln-green ' });
  expect(revised.html).toBe('<p>kiln-green shift</p><p>kiln-green supplies</p><p>kiln-blues stays</p>');
  const second = patchDocument(revised, { op: 'doc.replace_text', find: 'kiln-green', replace: '<green>', occurrence: 2 });
  expect(second.html).toBe('<p>kiln-green shift</p><p>&lt;green&gt; supplies</p><p>kiln-blues stays</p>');
  expect(() => patchDocument(source, { op: 'doc.replace_text', find: 'kiln-red ', replace: 'kiln-green ' }))
    .toThrow(expect.objectContaining({ code: 'invalid-range', message: expect.stringContaining('not found') }));
  expect(() => patchDocument(source, { op: 'doc.replace_text', find: '', replace: '' }))
    .toThrow(expect.objectContaining({ code: 'invalid-data', message: 'Supply text to find.' }));
});

it('rewrites a unique selection within a block and preserves text and marks outside it', () => {
  const source = doc('<p><b>Keep the green</b><br><i> proof today.</i></p>');
  const selection = { from: 11, to: 22, text: 'green proof' };
  const patch = { op: 'doc.rewrite_selection', expected: selection.text, markdown: '**signed copy**' } as const;
  expect(patchDocument(source, patch, selection).html).toBe('<p><b>Keep the </b><strong>signed copy</strong><i> today.</i></p>');
  for (const selected of [undefined, { ...selection, to: 11 }, { ...selection, text: 'green' }]) {
    expect(() => patchDocument(source, patch, selected)).toThrow(expect.objectContaining({ code: 'invalid-range' }));
  }
  expect(() => patchDocument(doc(source.html.repeat(2)), patch, selection))
    .toThrow(expect.objectContaining({ code: 'invalid-range', message: expect.stringContaining('occurs once') }));
  expect(() => patchDocument(source, { ...patch, markdown: 'One\n\nTwo' }, selection))
    .toThrow(expect.objectContaining({ code: 'invalid-range', message: expect.stringContaining('single Markdown paragraph') }));
});

it('preserves authored document formatting, sections and embedded images while sanitizing HTML', () => {
  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const source = '<div data-page-size="a4" data-page-margin="wide" data-orientation="landscape" hidden></div>'
    + '<div data-page-region="header"><p>Dispatch</p></div>'
    + '<section data-columns="2"><p data-paragraph-style="title" style="font-family:Georgia;line-height:1.5">Proof</p>'
    + '<p><span data-document-comment="Check dates"><em>Check dates</em></span></p>'
    + '<table><tbody><tr><td colspan="2">Two columns</td></tr></tbody></table>'
    + '<p><img src="' + image + '" alt="Sample" width="1" height="1"></p>'
    + '<div data-page-break=""></div></section><div data-page-region="footer"><p>Archive</p></div>';
  const sanitized = cleanDocument(source + '<script>bad()</script><img src="https://example.org/pixel" onload="bad()">');
  expect(sanitized).toBe(cleanDocument(source));
  const revised = patchDocument(doc(sanitized), { op: 'doc.replace_text', find: 'Check dates', replace: 'Confirm dates' });
  for (const snippet of ['data-page-size="a4"', 'data-page-margin="wide"', 'data-orientation="landscape"',
    'data-page-region="header"', 'data-page-region="footer"', 'data-columns="2"', 'data-paragraph-style="title"',
    'data-document-comment="Check dates"', 'font-family:Georgia', 'line-height:1.5', 'colspan="2"', image, 'data-page-break']) {
    expect(revised.html).toContain(snippet);
  }
  expect(revised.html).toContain('<em>Confirm dates</em>');
  expect(toMarkdown(revised.html)).toContain('Confirm dates');
  expect(toMarkdown(revised.html)).not.toContain('data-page-size');
});

it('keeps a table written inside another table caption as a block ahead of that table', () => {
  const html = '<table><caption>Head<table><tr><td>Inner</td></tr></table></caption><tr><td>Outer</td></tr></table>';
  expect(cleanDocument(html)).toBe('<div>Head<table><tr><td>Inner</td></tr></table></div><table><tr><td>Outer</td></tr></table>');
});

it('formats a section without changing its text or formatting adjacent sections', () => {
  const source = doc('<h2>Dispatch</h2><p><b>Hello</b> <i>courier</i></p><h2>Archive</h2><p>Later</p>');
  const revised = patchDocument(source, {
    op: 'doc.format', section: 1, bold: false, italic: false, underline: true, font: 'Georgia', align: 'center',
  });
  expect(revised.html).not.toMatch(/<(b|i)>/u);
  expect(revised.html).toContain('<h2 style="text-align:center">');
  expect(revised.html).toContain('font-family:Georgia');
  expect(revised.html).toContain('<u>');
  expect(revised.html).toContain('<h2>Archive</h2><p>Later</p>');
  expect(readDocument(revised).text).toEqual(readDocument(source).text);
});

it('formats size, color, highlight and spacing on one typeface span', () => {
  const { html } = patchDocument(doc('<p><span style="font-family: Arial">Plan</span></p>'),
    { op: 'doc.format', size: '18pt', color: '#cf3f49', highlight: '#fff09c', spacing: '1.5' });
  expect(html.match(/<span/gu)).toHaveLength(1);
  expect(html).toMatch(/font-family: ?Arial/u);
  expect(html).toMatch(/font-size: ?18pt/u);
  expect(html).toMatch(/[;"] ?color: ?#cf3f49/u);
  expect(html).toMatch(/<mark style="background-color: ?#fff09c/u);
  expect(html).toMatch(/line-height: ?1\.5/u);
  expect(() => patchDocument(doc('<p>Plan</p>'), { op: 'doc.format', size: 'huge' })).toThrow('size "huge"');
});
