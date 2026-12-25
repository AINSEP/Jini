import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { pdfHtmlExporter } from '../src/write/pdf-html.js';

// The fonts the document editors offer, and the PDF font that draws each one.
const editorFonts = [
  ['Arial', 'Roboto-Regular'],
  ['Calibri', 'Roboto-Regular'],
  ['Cambria', 'Roboto-Regular'],
  ['Georgia', 'Times-Roman'],
  ['Helvetica', 'Roboto-Regular'],
  ['Verdana', 'Roboto-Regular'],
  ['Courier New', 'Courier'],
  ['Times New Roman', 'Times-Roman'],
] as const;

// Each way a style attribute can hold a font name. Browsers write `&quot;` for a name with a space.
const forms = {
  'no quotes': (name: string) => `style="font-family: ${name}"`,
  'single quotes': (name: string) => `style="font-family: '${name}'"`,
  'double quotes': (name: string) => `style='font-family: "${name}"'`,
  'quote entities': (name: string) => `style="font-family: &quot;${name}&quot;"`,
};

/** The fonts named in the produced file, without the prefix that marks an embedded subset. */
async function fontsIn(html: string): Promise<string[]> {
  const { bytes } = await pdfHtmlExporter.write({ document: { html }, limits: {} });
  const names = new Set<string>();
  for (const [, object] of (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type'))?.toString() !== '/Font') continue;
    const name = object.get(PDFName.of('BaseFont'))?.toString();
    if (name) names.add(name.slice(1).replace(/^[A-Z]{6}\+/u, ''));
  }
  return [...names].sort();
}

const sample = (style: string) => `<p><span ${style}>Sample words</span></p>`;

describe.each(Object.entries(forms))('a font name written with %s', (_form, style) => {
  it.each(editorFonts)('draws %s with %s', async (name, drawn) => {
    expect(await fontsIn(sample(style(name)))).toEqual([drawn]);
  });

  it('draws an unknown font with the default font', async () => {
    expect(await fontsIn(sample(style('Nonexistent Sans 3')))).toEqual(['Roboto-Regular']);
  });
});

it('takes the first font of a list that the PDF has, however the name is cased', async () => {
  expect(await fontsIn(sample('style="font-family: Consolas, &quot;courier new&quot;, serif"'))).toEqual(['Courier']);
  expect(await fontsIn(sample(`style="font-family: 'Times New Roman', serif"`))).toEqual(['Times-Roman']);
});
