import { Document, Math as Equation, MathFraction, MathRun, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { readDocxHtml, readWordText } from '../src/read/docx.js';
import { docxExporter } from '../src/write/docx.js';

async function budget(display: boolean) {
  const share = new Equation({ children: [new MathFraction({
    numerator: [new MathRun('a')], denominator: [new MathRun('b')],
  })] });
  const paragraph = new Paragraph({ children: [new TextRun('Share: '), share, new TextRun(' remaining')] });
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [paragraph] }] }));
  if (!display) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  const path = 'word/document.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(path, xml.replace('<m:oMath>', '<m:oMathPara><m:oMath>').replace('</m:oMath>', '</m:oMath></m:oMathPara>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

it.each([false, true])('preserves the numerator and denominator through Word import and export (display %s)', async display => {
  const html = await readDocxHtml({ bytes: await budget(display) });
  expect(html).toContain('Share: $\\frac{a}{b}$ remaining');
  const { bytes } = await docxExporter.write({ document: { html }, limits: {} });
  expect(await readDocxHtml({ bytes })).toContain('Share: $\\frac{a}{b}$ remaining');
});

it.each(['mammoth', 'word-extractor'] as const)('reads the fraction in context with %s', async docxText => {
  const bytes = await budget(false);
  const text = await readWordText({ bytes, format: 'docx', docxText });
  expect(text).toContain('Share: $\\frac{a}{b}$ remaining');
});

it('labels an approximation when a Word equation carries unsupported character formatting', async () => {
  const zip = await JSZip.loadAsync(await budget(false));
  const path = 'word/document.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(path, xml.replace('<m:r>', '<m:r><w:rPr><w:color w:val="004499"/></w:rPr>'));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  expect(await readDocxHtml({ bytes })).toContain('Share: [approximate] $\\frac{a}{b}$ remaining');
});
