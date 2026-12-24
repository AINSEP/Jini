import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { docxExporter } from '../src/write/docx.js';
import type { RichPageSetup } from '../src/write/page-setup.js';

// The fonts the document editors offer.
const editorFonts = ['Arial', 'Calibri', 'Cambria', 'Georgia', 'Helvetica', 'Verdana', 'Courier New', 'Times New Roman'];

// Each way a style attribute can hold a font name. Browsers write `&quot;` for a name with a space.
const forms = {
  'no quotes': (name: string) => `style="font-family: ${name}"`,
  'single quotes': (name: string) => `style="font-family: '${name}'"`,
  'double quotes': (name: string) => `style='font-family: "${name}"'`,
  'quote entities': (name: string) => `style="font-family: &quot;${name}&quot;"`,
};

/** The font of every run in the parts of the produced file whose name starts with `part`. */
async function runFonts({ html, part = 'document', page }: { html: string; part?: string; page?: RichPageSetup }): Promise<string[]> {
  const { bytes } = await docxExporter.write({ document: { html, ...(page ? { page } : {}) }, limits: {} });
  const zip = await JSZip.loadAsync(bytes);
  const parts = await Promise.all(zip.file(new RegExp(`^word/${part}\\d*\\.xml$`, 'u')).map(file => file.async('string')));
  // The converter writes a header and footer with generated namespace prefixes rather than `w`.
  return parts.flatMap(xml => [...xml.matchAll(/<(?:w:)?rFonts [^>]*?\w+:ascii="([^"]*)"/gu)].map(match => match[1]!));
}

const sample = (style: string) => `<p><span ${style}>Sample words</span></p>`;

describe.each(Object.entries(forms))('a font name written with %s', (_form, style) => {
  it.each(editorFonts)('keeps %s', async name => {
    expect(await runFonts({ html: sample(style(name)) })).toEqual([name]);
  });

  it('keeps an unknown font for the reader of the document to replace', async () => {
    expect(await runFonts({ html: sample(style('Nonexistent Sans 3')) })).toEqual(['Nonexistent Sans 3']);
  });
});

it('keeps the first font of a list', async () => {
  expect(await runFonts({ html: sample('style="font-family: &quot;Courier New&quot;, monospace"') })).toEqual(['Courier New']);
});

it('keeps a quoted font name in a page header and footer', async () => {
  const region = sample('style="font-family: &quot;Times New Roman&quot;"');
  const page = { headerHtml: region, footerHtml: region };
  expect(await runFonts({ html: '<p>Body</p>', part: 'header', page })).toEqual(['Times New Roman']);
  expect(await runFonts({ html: '<p>Body</p>', part: 'footer', page })).toEqual(['Times New Roman']);
});

it('keeps a quoted font name in a header held in the document', async () => {
  const html = `<div data-page-region="header">${'<span style="font-family: &quot;Courier New&quot;">Head</span>'}</div><p>Body</p>`;
  expect(await runFonts({ html, part: 'header' })).toEqual(['Courier New']);
});

// Values with a font name in none of their places.
const nameless = {
  'empty single quotes': `style="font-family: ''"`,
  'empty double quotes': `style='font-family: ""'`,
  'empty quote entities': 'style="font-family: &quot;&quot;"',
  'a lone comma': 'style="font-family: ,"',
  'quotes and commas': `style="font-family: '', ''"`,
};

it.each(Object.entries(nameless))('writes no empty font name for %s', async (_value, style) => {
  expect(await runFonts({ html: sample(style) })).not.toContain('');
});

it('keeps the other styles of a run whose font has no name', async () => {
  const { bytes } = await docxExporter.write({ document: { html: sample(`style="font-family: ''; font-size: 20px"`) }, limits: {} });
  const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('Sample words');
  expect(xml).toMatch(/<w:sz w:val="30"/u);
  expect(xml).not.toMatch(/<w:rFonts [^>]*=""/u);
});
