import { describe, expect, it } from 'vitest';
import { patchDocument, readFormatting } from '../src/docs/patches.js';
import type { DocumentPatch } from '../src/docs/types.js';

const doc = (html: string, ...patches: DocumentPatch[]) => patches.reduce((content, patch) => patchDocument(content, patch),
  { kind: 'Document' as const, html }).html;

describe('phrase formatting', () => {
  it('styles only the phrase, splitting the formatting around it', () => {
    expect(doc('<p>one two three</p>', { op: 'doc.format', find: 'two', bold: true, color: '#ff0000' }))
      .toBe('<p>one <strong><span style="color:#ff0000">two</span></strong> three</p>');
    expect(doc('<p><strong>one two three</strong></p>', { op: 'doc.format', find: 'two', bold: false }))
      .toBe('<p><strong>one </strong>two<strong> three</strong></p>');
    expect(doc('<p><span style="color:#000000">one two</span></p>', { op: 'doc.format', find: 'two', size: '18px' }))
      .toBe('<p><span style="color:#000000">one </span><span style="color:#000000;font-size:18px">two</span></p>');
  });

  it('chooses one occurrence and says when the phrase is missing', () => {
    expect(doc('<p>x and x</p>', { op: 'doc.format', find: 'x', occurrence: 2, strikethrough: true })).toBe('<p>x and <s>x</s></p>');
    expect(() => doc('<p>x</p>', { op: 'doc.format', find: 'y', bold: true })).toThrow('The text was not found');
  });

  it('sets superscript, subscript, code and links, and leaves footnote markers alone', () => {
    const html = '<p>H2O x2<sup data-footnote="n" title="n">†</sup></p>';
    expect(doc(html, { op: 'doc.format', find: '2', occurrence: 1, subscript: true })).toContain('H<sub>2</sub>O');
    expect(doc('<p><sub>a</sub></p>', { op: 'doc.format', superscript: true })).toBe('<p><sup>a</sup></p>');
    expect(doc(html, { op: 'doc.format', superscript: false })).toContain('<sup data-footnote="n" title="n">†</sup>');
    expect(doc('<p>see docs</p>', { op: 'doc.format', find: 'docs', link: 'https://example.com/' }))
      .toBe('<p>see <a href="https://example.com/">docs</a></p>');
    expect(doc('<p><a href="https://example.com/">docs</a></p>', { op: 'doc.format', link: 'none' })).toBe('<p>docs</p>');
    expect(() => doc('<p>a</p>', { op: 'doc.format', link: 'javascript:alert(1)' })).toThrow('Links must start with');
  });

  it('clears formatting from a phrase or from a whole section including paragraph settings', () => {
    const html = '<h1>A</h1><p style="text-align:center" data-paragraph-style="title"><strong><mark style="background-color:#ffff00">bold mark</mark></strong></p>';
    expect(doc(html, { op: 'doc.format', find: 'mark', clear: true })).toContain('<strong><mark style="background-color:#ffff00">bold </mark></strong>mark');
    expect(doc(html, { op: 'doc.format', section: 1, clear: true })).toBe('<h1>A</h1><p>bold mark</p>');
  });

  it('changes heading level, title style and indent', () => {
    expect(doc('<p>Intro</p>', { op: 'doc.format', heading: 2, indent: 2 })).toBe('<h2 style="margin-inline-start:48px">Intro</h2>');
    expect(doc('<h2>Intro</h2>', { op: 'doc.format', heading: 0, paragraphStyle: 'subtitle' })).toBe('<p data-paragraph-style="subtitle">Intro</p>');
    expect(doc('<ul><li><p>a</p></li></ul>', { op: 'doc.format', heading: 1 })).toBe('<ul><li><p>a</p></li></ul>');
  });
});

describe('columns, page setup and inserted elements', () => {
  const html = '<h1>One</h1><p>a</p><h2>Sub</h2><p>b</p>';

  it('lays a section out in columns without losing its headings, then removes them', () => {
    const laid = doc(html, { op: 'doc.format', section: 1, columns: 2 });
    expect(laid).toBe('<h1>One</h1><section data-columns="2"><p>a</p></section><h2>Sub</h2><section data-columns="2"><p>b</p></section>');
    expect(doc(laid, { op: 'doc.format', section: 1, columns: 1 })).toBe(html);
  });

  it('sets page properties, header and footer, and removes them', () => {
    const set = doc(html, { op: 'doc.page', size: 'a4', orientation: 'landscape', header: 'Top\nline', footer: 'Foot' });
    expect(readFormatting({ kind: 'Document', html: set }).elements).toMatchObject({
      page: { size: 'a4', margin: 'normal', orientation: 'landscape' }, header: 'Topline', footer: 'Foot' });
    expect(set).toMatch(/^<div [^>]*data-page-size="a4"[^>]*><\/div><div data-page-region="header">Top<br \/>line<\/div><h1>/u);
    expect(set.endsWith('<div data-page-region="footer">Foot</div>')).toBe(true);
    const appended = doc(set, { op: 'doc.insert_element', element: 'page_break' });
    expect(appended).toContain('<div data-page-break="true"></div><div data-page-region="footer">');
    expect(doc(set, { op: 'doc.page', header: '' })).not.toContain('data-page-region="header"');
    expect(() => doc(html, { op: 'doc.page' })).toThrow('Supply a paper size');
  });

  it('adds comments and footnotes to a phrase, lists them, and removes them by number', () => {
    const noted = doc('<p>alpha <em>beta</em> gamma</p>',
      { op: 'doc.insert_element', element: 'comment', find: 'beta gam', text: 'check' },
      { op: 'doc.insert_element', element: 'footnote', find: 'alpha', text: 'source' });
    expect(readFormatting({ kind: 'Document', html: noted }).elements).toMatchObject({
      comments: [{ comment: 1, on: 'beta gam', text: 'check' }], footnotes: [{ footnote: 1, text: 'source' }],
    });
    expect(doc(noted, { op: 'doc.remove_element', element: 'comment' }, { op: 'doc.remove_element', element: 'footnote' }))
      .toBe('<p>alpha <em>beta</em> gamma</p>');
    expect(() => doc(noted, { op: 'doc.remove_element', element: 'comment', index: 2 })).toThrow('There is no comment 2');
    expect(() => doc(noted, { op: 'doc.insert_element', element: 'comment', find: 'alpha' })).toThrow('needs find');
  });

  it('inserts a table of contents, refreshes it in place, and adds breaks and rules', () => {
    const listed = doc(html, { op: 'doc.insert_element', element: 'table_of_contents' });
    expect(listed).toMatch(/^<nav data-document-contents="true"><p>One<\/p><p style="margin-inline-start:24px">Sub<\/p><\/nav>/u);
    const refreshed = doc(listed.replace('<h1>One</h1>', '<h1>Uno</h1>'), { op: 'doc.insert_element', element: 'table_of_contents' });
    expect(refreshed.match(/<nav/gu)).toHaveLength(1);
    expect(refreshed).toContain('<p>Uno</p>');
    expect(doc(html, { op: 'doc.insert_element', element: 'horizontal_rule', afterSection: 2 })).toBe(`${html}<hr />`);
    expect(() => doc('<p>a</p>', { op: 'doc.insert_element', element: 'table_of_contents' })).toThrow('Add a heading');
  });

  it('moves a section with its subsections', () => {
    const two = `${html}<h1>Two</h1><p>c</p>`;
    expect(doc(two, { op: 'doc.move_section', section: 3, before: 1 })).toBe(`<h1>Two</h1><p>c</p>${html}`);
    expect(doc(two, { op: 'doc.move_section', section: 1 })).toBe(`<h1>Two</h1><p>c</p>${html}`);
    expect(() => doc(two, { op: 'doc.move_section', section: 1, before: 2 })).toThrow('cannot move before itself');
  });
});

describe('tables', () => {
  const table = '<table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></tbody></table>';
  const rows = (html: string) => Array.from(html.matchAll(/<tr>(.*?)<\/tr>/gu), row => row[1]!.replace(/<\/?p>|<p \/>/gu, ''));

  it('inserts rows and columns, growing merged cells across the line', () => {
    expect(rows(doc(table, { op: 'doc.edit_table', table: 1, action: 'insert_row', row: 2 })))
      .toEqual(['<th>a</th><th>b</th>', '<td></td><td></td>', '<td>c</td><td>d</td>']);
    expect(rows(doc(table, { op: 'doc.edit_table', table: 1, action: 'insert_column' })))
      .toEqual(['<th>a</th><th>b</th><th></th>', '<td>c</td><td>d</td><td></td>']);
    const merged = doc(table, { op: 'doc.edit_table', table: 1, action: 'merge_cells', row: 1, column: 1, toRow: 2, toColumn: 1 });
    expect(rows(merged)).toEqual(['<th rowspan="2">ac</th><th>b</th>', '<td>d</td>']);
    expect(rows(doc(merged, { op: 'doc.edit_table', table: 1, action: 'insert_row', row: 2 })))
      .toEqual(['<th rowspan="3">ac</th><th>b</th>', '<td></td>', '<td>d</td>']);
    expect(rows(doc(merged, { op: 'doc.edit_table', table: 1, action: 'split_cell', row: 2, column: 1 })))
      .toEqual(['<th>ac</th><th>b</th>', '<td></td><td>d</td>']);
  });

  it('turns header rows, columns and cells on and off', () => {
    expect(rows(doc(table, { op: 'doc.edit_table', table: 1, action: 'toggle_header_row' })))
      .toEqual(['<td>a</td><td>b</td>', '<td>c</td><td>d</td>']);
    expect(rows(doc(table, { op: 'doc.edit_table', table: 1, action: 'toggle_header_column' })))
      .toEqual(['<th>a</th><th>b</th>', '<th>c</th><td>d</td>']);
    expect(rows(doc(table, { op: 'doc.edit_table', table: 1, action: 'toggle_header_cell', row: 2, column: 2 })))
      .toEqual(['<th>a</th><th>b</th>', '<td>c</td><th>d</th>']);
  });

  it('keeps details, equations and video written as HTML in inserted text', () => {
    const added = doc('<p>x</p>', { op: 'doc.insert', markdown: '<details><summary>More</summary><p>y</p></details>\n\n'
      + '<div data-type="block-math" data-latex="E=mc^2"></div>' });
    expect(added).toContain('<details><summary>More</summary><p>y</p></details>');
    expect(added).toContain('data-latex="E=mc^2"');
  });

  it('deletes rows, columns and whole tables', () => {
    expect(rows(doc(table, { op: 'doc.remove_element', element: 'table_rows', table: 1, index: 1 }))).toEqual(['<td>c</td><td>d</td>']);
    expect(rows(doc(table, { op: 'doc.remove_element', element: 'table_columns', table: 1, index: 2 }))).toEqual(['<th>a</th>', '<td>c</td>']);
    const merged = doc(table, { op: 'doc.edit_table', table: 1, action: 'merge_cells', row: 1, column: 1, toRow: 2, toColumn: 1 });
    expect(rows(doc(merged, { op: 'doc.remove_element', element: 'table_rows', table: 1, index: 1 }))).toEqual(['<th>ac</th><td>d</td>']);
    expect(doc(`<p>x</p>${table}`, { op: 'doc.remove_element', element: 'table' })).toBe('<p>x</p>');
    expect(() => doc(table, { op: 'doc.remove_element', element: 'table_rows', table: 1, count: 2 })).toThrow('at least one row');
    expect(() => doc(table, { op: 'doc.remove_element', element: 'table_rows' })).toThrow('Supply the table number');
    expect(() => doc(table, { op: 'doc.edit_table', table: 2, action: 'insert_row' })).toThrow('There is no table 2');
  });
});
