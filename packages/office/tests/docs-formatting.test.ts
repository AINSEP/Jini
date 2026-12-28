import { describe, expect, it } from 'vitest';
import { createDocCommands, patchDocument, readFormatting } from '../src/docs.js';
import type { DocumentPatch } from '../src/docs/types.js';

const picture = '<img src="data:image/png;base64,aGk=" alt="Chart">';
const doc = (html: string) => ({ kind: 'Document' as const, html });
function run(html: string, patch: DocumentPatch, selected?: string) {
  const lost: string[] = [];
  const selection = selected === undefined ? undefined : { from: 1, to: 2, text: selected };
  const result = patchDocument(doc(html), patch, selection, item => lost.push(item)).html;
  return { html: result.trim(), lost };
}
const replace = (markdown: string, extra: object = {}) => ({ op: 'doc.replace_section', section: 1, markdown, ...extra }) as DocumentPatch;
const rewrite = (expected: string, markdown: string, extra: object = {}) => ({ op: 'doc.rewrite_selection', expected, markdown, ...extra }) as DocumentPatch;

const styled = '<h1>Plan</h1>'
  + '<p style="text-align:center"><span style="color:#ff0000;font-family:Arial;font-size:14pt">Old intro</span></p>'
  + `<p style="text-align:center">${picture}</p>`
  + '<p>Keep the <mark style="background-color:#ffff00">deadline</mark> and <u>budget</u>.</p>';

describe('formatting across a section replacement', () => {
  it('keeps fonts, sizes, colors, highlight, underline, alignment and pictures', () => {
    const { html, lost } = run(styled, replace('New intro\n\nMind the deadline and the budget.'));
    expect(lost).toEqual([]);
    expect(html).toContain('<p style="text-align:center"><span style="font-family:Arial;font-size:14pt;color:#ff0000">New intro</span></p>');
    expect(html).toContain('<img src="data:image/png;base64,aGk=" alt="Chart" />');
    expect(html).toContain('<mark style="background-color:#ffff00">deadline</mark>');
    expect(html).toContain('<u>budget</u>');
  });

  it('names what it cannot place', () => {
    const { lost } = run(styled, replace('Only one line now.'));
    expect(lost).toEqual(expect.arrayContaining(['highlight #ffff00 on "deadline"', 'underline on "budget"']));
  });

  it('gives added paragraphs what every old paragraph had', () => {
    const { html, lost } = run('<h1>A</h1><p style="text-align:right"><span style="color:#00f">One</span></p>', replace('Two\n\nThree'));
    expect(lost).toEqual([]);
    expect(html.match(/text-align:right/gu)).toHaveLength(2);
    expect(html.match(/color:#00f/gu)).toHaveLength(2);
  });

  it('does not override formatting the new content sets itself', () => {
    const { html } = run('<h1>A</h1><p style="text-align:right"><span style="color:#00f">One</span></p>',
      replace('<p style="text-align:left"><span style="color:#f00">Two</span></p>'));
    expect(html).toBe('<h1>A</h1><p style="text-align:left"><span style="color:#f00">Two</span></p>');
  });

  it('keeps a picture inside a paragraph, and a picture on its own, once', () => {
    const { html } = run(`<h1>A</h1><p>See this ${picture}</p>${picture.replace('Chart', 'Map').replace('aGk=', 'bWFw')}`, replace('Look here'));
    expect(html).toMatch(/<p>Look here<img [^>]*alt="Chart" \/><\/p>\s*<img [^>]*alt="Map" \/>/u);
    expect(run(`<h1>A</h1><p>${picture}</p>`, replace(`Text ${picture}`)).html.match(/<img/gu)).toHaveLength(1);
  });

  it('retains tables and lists dropped formatting even when keepFormatting is false', () => {
    const { html, lost } = run(styled + '<table><tbody><tr><td>x</td></tr></tbody></table><p><sup data-footnote="n">†</sup></p>',
      replace('Plain', { keepFormatting: false }));
    expect(html).toBe('<h1>Plan</h1><p>Plain</p>\n<table><tbody><tr><td>x</td></tr></tbody></table>');
    expect(lost).toEqual(expect.arrayContaining(['align center on "Old intro"', 'color #ff0000 on "Old intro"',
      'font Arial on "Old intro"', 'size 14pt on "Old intro"', 'highlight #ffff00 on "deadline"', 'underline on "budget"',
      'picture "Chart"', '1 footnote']));
    expect(lost).not.toContain('1 table');
  });

  it('deletes omitted tables when removeTables is set, keeping supplied ones and other sections', () => {
    const table = (cell: string) => `<table><tbody><tr><td>${cell}</td></tr></tbody></table>`;
    const html = `<h1>A</h1>${table('First')}<p>old</p><section>${table('Second')}</section><h1>B</h1>${table('Outside')}`;
    const removed = run(html, replace('New text', { removeTables: true }));
    expect(removed.html).not.toMatch(/First|Second/u);
    expect(removed.html).toContain(`<p>New text</p>`);
    expect(removed.html).toContain(`<h1>B</h1>${table('Outside')}`);
    const supplied = run(html, replace(`New text\n\n${table('First')}`, { removeTables: true }));
    expect(supplied.html.match(/<table>/gu)).toHaveLength(2);
    expect(supplied.html).toContain(table('First'));
    expect(supplied.html).not.toContain('Second');
    expect(run(html, replace('New text', { removeTables: false })).html.match(/<table>/gu)).toHaveLength(3);
  });

  it('keeps omitted tables alongside a supplied copy and leaves the next section alone', () => {
    const first = '<table><tbody><tr><td>First</td></tr></tbody></table>';
    const second = '<table><tbody><tr><td colspan="2"><strong>Second</strong></td></tr></tbody></table>';
    const outside = '<table><tbody><tr><td>Outside</td></tr></tbody></table>';
    const { html, lost } = run(`<h1>A</h1>${first}<p>old</p><section>${second}</section><h1>B</h1>${outside}`,
      replace(`New text\n\n${first}`));
    expect(html.match(/<table>/gu)).toHaveLength(3);
    expect(html).toContain(first);
    expect(html).toContain(`${second}<h1>B</h1>${outside}`);
    expect(lost).toEqual([]);
  });

  it.each(['Draft', 'Approved'])('keeps a single Markdown table with status %s', status => {
    const original = '<table><tbody><tr><th><p>Item</p></th><th><p>Status</p></th></tr>'
      + '<tr><td><p>Report</p></td><td><p>Draft</p></td></tr></tbody></table>';
    const { html, lost } = run(`<h1>Plan</h1>${original}`,
      replace(`Updated plan\n\n| Item | Status |\n| --- | --- |\n| Report | ${status} |`));
    expect(html.match(/<table>/gu)).toHaveLength(1);
    expect(html).toContain(`<td>${status}</td>`);
    expect(html).not.toContain(original);
    expect(lost).toEqual([]);
  });

  it('treats a fully rewritten Markdown table as a replacement', () => {
    const { html } = run('<h1>Plan</h1><table><tr><th>Item</th></tr><tr><td>Report</td></tr></table>',
      replace('| Decision |\n| --- |\n| Approved |'));
    expect(html.match(/<table>/gu)).toHaveLength(1);
    expect(html).toContain('<th>Decision</th>');
    expect(html).toContain('<td>Approved</td>');
    expect(html).not.toContain('Report');
  });

  it('restores an omitted table before a table whose body was edited', () => {
    const omitted = '<table><tbody><tr><th>Owner</th></tr><tr><td>Team</td></tr></tbody></table>';
    const edited = '<table><tbody><tr><th>Status</th></tr><tr><td>Draft</td></tr></tbody></table>';
    const { html } = run(`<h1>Plan</h1>${omitted}${edited}`,
      replace('| Status |\n| --- |\n| Approved |'));
    expect(html.match(/<table>/gu)).toHaveLength(2);
    expect(html).toContain(omitted);
    expect(html).toContain('<td>Approved</td>');
    expect(html).not.toContain('Draft');
  });

  it('keeps a heading style when the replacement renames it', () => {
    const { html } = run('<h1 style="text-align:center">Old</h1><p>x</p>', replace('# New\n\ny'));
    expect(html).toBe('<h1 style="text-align:center">New</h1>\n<p>y</p>');
  });
});

describe('formatting across a selection rewrite', () => {
  it('keeps the style of a selection that crosses formatting', () => {
    const html = '<p>Say <span style="color:#ff0000"><strong>red</strong> words</span> now</p>';
    const result = run(html, rewrite('red words', 'crimson text'), 'red words');
    expect(result.lost).toEqual([]);
    expect(result.html).toContain('<span style="color:#ff0000">crimson text</span>');
  });

  it('keeps a picture inside the selection and re-applies a styled word', () => {
    const html = `<p><u>Alpha</u> ${picture}beta</p>`;
    const result = run(html, rewrite('Alpha beta', 'Now Alpha'), 'Alpha beta');
    expect(result.html).toContain('alt="Chart"');
    expect(result.html).toContain('<u>Alpha</u>');
    expect(result.lost).toEqual([]);
  });

  it('keeps the outer typeface when it styles part of a span', () => {
    const html = '<p><span style="font-family:Arial">one <span style="font-family:Arial;color:#f00">two</span></span> three</p>';
    const result = run(html, rewrite('two three', 'four two'), 'two three');
    expect(result.html).toMatch(/color:#f00[^>]*>two</u);
    expect(result.lost).toEqual([]);
  });

  it('names what a rewrite loses', () => {
    const html = `<p><span style="color:#f00">Hot</span> ${picture}day</p>`;
    const result = run(html, rewrite('Hot day', 'Cold night', { keepFormatting: false }), 'Hot day');
    expect(result.lost).toEqual(['picture "Chart"', 'color #f00 on "Hot"']);
  });
});

describe('doc.read formatting', () => {
  it('lists styled blocks by section', () => {
    expect(readFormatting(doc(styled))).toEqual({ formattingTruncated: false, formatting: [
      { section: 1, type: 'p', text: 'Old intro', align: 'center', runs: [{ text: 'Old intro', font: 'Arial', size: '14pt', color: '#ff0000' }] },
      { section: 1, type: 'p', text: '', align: 'center', pictures: ['Chart'] },
      { section: 1, type: 'p', text: 'Keep the deadline and budget.', runs: [{ text: 'deadline', highlight: '#ffff00' }, { text: 'budget', underline: 'yes' }] },
    ] });
    expect(readFormatting(doc(styled), 2).formatting).toEqual([]);
    expect(readFormatting(doc(picture)).formatting).toEqual([{ section: 0, type: 'img', text: '', pictures: ['Chart'] }]);
  });

  it('stays small and says when it left something out', () => {
    const long = '<p style="text-align:center">' + 'x'.repeat(500) + '</p>';
    const result = readFormatting(doc(long.repeat(500)));
    expect(result.formattingTruncated).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThan(13_000);
    const busy = '<p>' + '<u>a</u> '.repeat(20) + '</p>';
    expect(readFormatting(doc(busy))).toMatchObject({ formattingTruncated: true });
  });
});

describe('document commands', () => {
  const target = { ref: 'doc-one' as never };
  const snapshot = { kind: 'Document' as const, target, title: 'T', revision: 1, acceptedRevision: 1, pending: 0, canUndo: true, html: styled };
  const commands = createDocCommands({
    docs: { open: async () => snapshot, edit: async () => ({ ...snapshot, revision: 2 }) } as never,
    resolve: () => target, publish: async () => [],
    selection: () => ({ from: 1, to: 2, text: 'Old intro' }),
  });
  const signal = new AbortController().signal;

  it('adds formatting to doc.read only when asked', async () => {
    expect(await commands.read({}, signal)).not.toHaveProperty('formatting');
    expect(await commands.read({ formatting: true, section: 1 }, signal)).toHaveProperty('formatting.0.runs');
  });

  it('reports lost formatting in the edit result', async () => {
    const lost = await commands.edit('doc.replace_section', { revision: 1, section: 1, markdown: 'x', keepFormatting: false }, signal);
    expect(lost).toMatchObject({ formattingLost: expect.arrayContaining(['picture "Chart"']) });
    const kept = await commands.edit('doc.rewrite_selection', { revision: 1, expected: 'Old intro', markdown: 'Hi' }, signal);
    expect(kept).not.toHaveProperty('formattingLost');
  });
});
