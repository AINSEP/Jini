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
