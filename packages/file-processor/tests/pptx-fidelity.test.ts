import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { pdfExporter } from '../src/write/pdf-browser.js';
import yauzl from 'yauzl';
import { expect, it } from 'vitest';
import { pptxExporter } from '../src/write/pptx.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');

it('exports ordered editable graphics, styling, image alt text, notes and deck metadata', async () => {
  const frame = { x: 1, y: 2, w: 3, h: 0.5 };
  const { bytes } = await pptxExporter.write({ limits: {}, document: {
    title: 'Quarterly deck',
    slides: [{ background: '#112233', notes: 'Speaker notes', graphics: [
      { ...frame, kind: 'rectangle', color: '#334455' },
      { ...frame, kind: 'image', bytes: png, type: 'png', altText: 'Chart preview' },
      { ...frame, kind: 'text', text: 'Revenue', color: '#EEFFAA', bold: true,
        fontFace: 'Arial', fontSize: 19, align: 'center' },
    ] }],
  } });
  const zip = await yauzl.fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  const parts = new Map<string, string>();
  try {
    for await (const entry of zip.eachEntry()) {
      if (!['ppt/slides/slide1.xml', 'ppt/notesSlides/notesSlide1.xml', 'docProps/core.xml'].includes(entry.fileName)) continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      parts.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
    }
  } finally { zip.close(); }
  const slide = parts.get('ppt/slides/slide1.xml') ?? '';
  expect(slide).toMatch(/<p:bg>[\s\S]*?val="112233"[\s\S]*?<\/p:bg>/);
  expect(slide).toMatch(/val="334455"[\s\S]*?<p:pic>[\s\S]*?descr="Chart preview"[\s\S]*?<\/p:pic>[\s\S]*?>Revenue<\/a:t>/);
  expect(slide).toContain('wrap="none"');
  expect(slide).toContain('typeface="Arial"');
  expect(slide).toContain('sz="1900"');
  expect(slide).toContain('algn="ctr"');
  expect(slide).toContain('val="EEFFAA"');
  expect(parts.get('ppt/notesSlides/notesSlide1.xml')).toContain('Speaker notes');
  expect(parts.get('docProps/core.xml')).toContain('<dc:title>Quarterly deck</dc:title>');
});

it('writes a custom-size deck with an edge-to-edge image and preserves its bytes', async () => {
  const { bytes } = await pptxExporter.write({ limits: {}, document: {
    canvas: { width: 10, height: 5.625 },
    slides: [{ images: [{ x: 0, y: 0, w: 10, h: 5.625, bytes: png, type: 'png' }] }],
  } });
  const zip = await JSZip.loadAsync(bytes);
  expect(await zip.file('ppt/presentation.xml')?.async('string')).toContain('<p:sldSz cx="9144000" cy="5143500"');
  expect(await zip.file('ppt/slides/slide1.xml')?.async('string')).toContain('<a:ext cx="9144000" cy="5143500"');
  const image = Object.values(zip.files).find(entry => /^ppt\/media\/.+\.png$/u.test(entry.name));
  expect(await image?.async('uint8array')).toEqual(new Uint8Array(png));
});

it('writes an image-only PDF with the browser writer', async () => {
  const { bytes, mime } = await pdfExporter.write({ limits: {}, document: {
    title: 'Capture',
    pages: [{ width: 960, height: 540, graphics: [
      { kind: 'image', type: 'png', bytes: png, x: 0, y: 0, width: 960, height: 540 },
    ] }],
  } });
  const pdf = await PDFDocument.load(bytes);
  expect(mime).toBe('application/pdf');
  expect(pdf.getTitle()).toBe('Capture');
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getSize()).toEqual({ width: 960, height: 540 });
  expect(pdf.getPage(0).node.Resources()?.toString()).toContain('/XObject');
});
