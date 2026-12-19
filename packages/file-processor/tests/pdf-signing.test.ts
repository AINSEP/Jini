import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument, PDFHexString, degrees } from 'pdf-lib';
import { expect, it } from 'vitest';
import { getDocumentProxy } from 'unpdf';
import { findPdfSignatureWidgets, signPdfCopy, type PdfSignInput } from '../src/write/pdf.js';

async function signatureDocument() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 500]);
  page.setCropBox(20, 30, 300, 400);
  page.setRotation(degrees(90));
  page.drawText('Original content', { x: 45, y: 330 });
  const widget = doc.context.obj({
    FT: 'Sig', Type: 'Annot', Subtype: 'Widget', T: PDFHexString.fromText('Approval'),
    Rect: [50, 70, 110, 150],
  });
  const ref = doc.context.register(widget);
  page.node.addAnnot(ref);
  doc.getForm();
  doc.catalog.getAcroForm()!.addField(ref);
  return doc.save({ updateFieldAppearances: false });
}

it('finds a signature widget in rotated crop coordinates and composes a separate signed copy', async () => {
  const bytes = await signatureDocument();
  const before = Uint8Array.from(bytes);
  const widgets = await findPdfSignatureWidgets({ bytes });
  expect(widgets).toHaveLength(1);
  expect(widgets[0]).toMatchObject({ label: 'Approval', kind: 'signature', source: 'widget', page: 1 });
  expect(widgets[0]?.x).toBeCloseTo(0.1);
  expect(widgets[0]?.y).toBeCloseTo(0.1);
  expect(widgets[0]?.width).toBeCloseTo(0.2);
  expect(widgets[0]?.height).toBeCloseTo(0.2);
  const font = await readFile(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/ttf/DejaVuSansMono-Oblique.ttf'));
  const at = '2026-01-01T00:00:00Z';
  const input: PdfSignInput = {
    bytes,
    fields: [
      { ...widgets[0]!, id: 'mark', signer: 'Ada', required: true, value: { kind: 'mark', appearanceId: 'approved', at } },
      { page: 1, kind: 'text', id: 'date', x: 0.5, y: 0.2, width: 0.3, height: 0.1,
        signer: 'Ada', required: true, value: { kind: 'text', text: '2026-01-01', at } },
    ],
    appearances: { approved: { kind: 'type', name: 'Ada Ελληνικά', initials: 'AE', font: 'custom' } },
    signatureFonts: { custom: font },
    certificate: { id: 'record-42', finalizedAt: at, sourceHash: 'a'.repeat(64) },
    includeCertificate: true,
  };
  const result = await signPdfCopy(input);
  expect(bytes).toEqual(before);
  expect(result.bytes.buffer).not.toBe(bytes.buffer);
  const reloaded = await PDFDocument.load(result.bytes);
  expect(reloaded.getForm().getFields()).toEqual([]);
  expect(reloaded.getPage(0).node.Annots()?.size()).toBe(0);
  const proxy = await getDocumentProxy(Uint8Array.from(result.bytes));
  try {
    expect(proxy.numPages).toBe(2);
    const text = async (index: number) => (await (await proxy.getPage(index)).getTextContent()).items
      .flatMap(item => 'str' in item ? [item.str] : []).join(' ');
    expect(await text(1)).toContain('Original content');
    // PDF.js reports the oblique font's word space as a separate run.
    expect(await text(1)).toContain('Ada   Ελληνικά');
    expect(await text(1)).toContain('2026-01-01');
    const audit = (await (await proxy.getPage(2)).getTextContent()).items
      .flatMap(item => 'str' in item && item.str ? [item.str] : []);
    expect(audit).toEqual([
      'Signing certificate', 'Electronic signatures and field completion',
      'Record ID record-42', 'Finalized (UTC) 2026-01-01T00:00:00Z',
      'Original PDF SHA-256 ' + 'a'.repeat(64),
      'Page 1 | signature | Required', 'Signer: Ada | Applied 2026-01-01T00:00:00Z',
      'Page 1 | text | Required', 'Signer: Ada | Applied 2026-01-01T00:00:00Z',
    ]);
  } finally { await proxy.loadingTask.destroy(); }
  await expect(signPdfCopy({ ...input, appearances: {} })).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining('missing') });
  await expect(signPdfCopy(input, { limits: { maxPages: 1 } })).rejects.toMatchObject({ code: 'too_large' });
});
