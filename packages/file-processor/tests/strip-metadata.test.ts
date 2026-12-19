import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { stripImageMetadata } from '../src/metadata/image.js';
import { stripPdfMetadata } from '../src/metadata/pdf.js';

describe('metadata removal', () => {
  it('removes PDF information and XMP bytes while retaining page content', async () => {
    const input = await PDFDocument.create();
    input.setTitle('private document title');
    const page = input.addPage([200, 300]);
    page.drawText('Keep this', { font: await input.embedFont(StandardFonts.Helvetica) });
    const xml = input.context.stream('private XMP payload', { Type: 'Metadata', Subtype: 'XML' });
    const ref = input.context.register(xml);
    input.catalog.set(PDFName.of('Metadata'), ref);
    const original = await input.save({ useObjectStreams: false });

    const output = await stripPdfMetadata({ bytes: original });
    const parsed = await PDFDocument.load(output, { updateMetadata: false });
    expect(parsed.context.trailerInfo.Info).toBeUndefined();
    expect(parsed.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
    expect(parsed.context.lookup(ref)).toBeUndefined();
    expect(Buffer.from(output).includes('private XMP payload')).toBe(false);
    expect(parsed.getPage(0).getSize()).toEqual({ width: 200, height: 300 });
    expect(parsed.getPage(0).node.Contents()).toBeTruthy();
    // Accessing the title creates an empty dictionary and can reuse an unoccupied reference.
    const titleReader = await PDFDocument.load(output, { updateMetadata: false });
    expect(titleReader.getTitle()).toBeUndefined();
    expect((await PDFDocument.load(original)).getTitle()).toBe('private document title');
  });

  it('removes image EXIF and applies its rotation to the pixels', async () => {
    const original = await sharp({ create: { width: 4, height: 7, channels: 3, background: '#00ff00' } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(original).metadata()).orientation).toBe(6);
    const cleaned = await stripImageMetadata({ bytes: original });
    const properties = await sharp(cleaned).metadata();
    expect(properties).toMatchObject({ width: 7, height: 4, format: 'jpeg' });
    expect(properties.exif).toBeUndefined();
    expect(properties.orientation).toBeUndefined();
  });

  it('rejects unsupported image formats and malformed documents', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
    await expect(stripImageMetadata({ bytes: svg })).rejects.toThrow('Expected JPEG, PNG, WebP or GIF');
    await expect(stripPdfMetadata({ bytes: Buffer.from('invalid') })).rejects.toThrow('No PDF header found');
  });
});
