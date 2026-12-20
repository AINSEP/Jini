import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import fontkit from '@pdf-lib/fontkit';
import { PDFBool, PDFDocument, PDFName } from 'pdf-lib';
import { mergePdfs } from '@jini-ai/file-processor/write/pdf';
import { viewerPdfText } from '@jini-ai/file-processor/read/pdf/browser';
import { adaptPdfMerger, createNodePdf } from '../../dist/pdf/adapters/node.js';
import { loadNodePdf } from '../../dist/pdf/adapters/node-document.js';
import { pdfSignatureFonts } from '../../dist/pdf/signing.js';
import { scanImage } from './image.mjs';

const api = createNodePdf({ merge: adaptPdfMerger(mergePdfs), readText: async ({ page }) => viewerPdfText((await page.getTextContent()).items) });
const common = { 'sample.name': "It's synthetic — Ελληνικά", 'sample.approved': true, 'sample.priority': 'Urgent', 'sample.region': 'South' };
const fixtures = {
  simple: { pages: 1, values: common },
  'multi-page': { pages: 3, values: { ...common, 'second.notes': 'Second page', 'second.labels': ['Green', 'Blue'] } },
  unicode: { pages: 1, values: common },
  flattened: { pages: 1 },
  scanned: { pages: 1, scanned: true },
  encrypted: { pages: null, encrypted: true, readFailure: 'encrypted', editFailure: 'encrypted' },
  signed: { pages: 1, signed: true, editFailure: 'signed' },
  xfa: { pages: 1, xfa: true, values: common },
  'xfa-dynamic': { pages: 1, xfa: true, readFailure: 'xfa', editFailure: 'xfa' },
  huge: { pages: 500 },
  malformed: { pages: null, readFailure: 'malformed', editFailure: 'malformed' },
  rotated: { pages: 3, angles: [90, 180, 270] },
  embedded: { pages: 1 },
};

async function readFixture({ name }) {
  // The generated XFA file has usable AcroForm widgets. NeedsRendering makes
  // those same widgets unsafe as a fallback, so exercise both paths.
  if (name === 'xfa-dynamic') {
    const doc = await PDFDocument.load(await readFixture({ name: 'xfa' }), { updateMetadata: false });
    doc.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
    return doc.save({ updateFieldAppearances: false });
  }
  return new Uint8Array(await readFile(new URL(`./${name}.pdf`, import.meta.url)));
}

function expectUnsupported({ result, reason }) {
  assert.equal(result.kind, 'unsupported', result.message);
  assert.equal(result.reason, reason);
  assert.ok(result.message);
}

function valueOf({ result }) {
  assert.equal(result.kind, 'ok', result.message);
  return result.value;
}

function assertNewBytes({ output, input }) {
  assert.ok(output instanceof Uint8Array);
  assert.notStrictEqual(output.buffer, input.buffer);
  assert.ok(output.byteLength);
}

async function savedDocument({ result, bytes, pageCount }) {
  const output = valueOf({ result });
  assertNewBytes({ output, input: bytes });
  const doc = await PDFDocument.load(output);
  assert.equal(doc.getPageCount(), pageCount);
  return doc;
}

function checkProfile({ info, fixture }) {
  if (fixture.xfa) assert.equal(info.acroFormFallback, Boolean(fixture.values));
  assert.equal(info.scanned, fixture.readFailure ? null : Boolean(fixture.scanned));
  assert.equal(info.hasTextLayer, fixture.readFailure ? null : !fixture.scanned);
  if (!fixture.encrypted) {
    assert.equal(info.metadata.author, 'Test fixture generator');
    assert.equal(info.metadata.createdAt, '2026-01-01T00:00:00.000Z');
  }
}

function checkSavedFields({ saved, fixture, values }) {
  assert.equal(saved.pageCount, fixture.pages);
  if (fixture.xfa) assert.equal(saved.xfa, false);
  for (const [name, value] of Object.entries(values)) assert.deepEqual(saved.fields.find((field) => field.name === name).value, value);
}

async function inspect({ name, fixture, bytes }) {
  const result = await api.inspect({ bytes });
  if (name === 'malformed') return expectUnsupported({ result, reason: 'malformed' });
  const info = valueOf({ result });
  assert.equal(info.pageCount, fixture.pages);
  assert.equal(info.encrypted, Boolean(fixture.encrypted));
  assert.equal(info.signed, fixture.encrypted ? null : Boolean(fixture.signed));
  assert.equal(info.xfa, fixture.encrypted ? null : Boolean(fixture.xfa));
  checkProfile({ info, fixture });
  if (fixture.values) {
    const field = info.fields.find(({ name }) => name === 'sample.name');
    assert.equal(field.type, 'text');
    assert.equal(field.required, true);
    assert.equal(info.fields.find(({ type }) => type === 'checkbox').value, false);
    assert.deepEqual(info.fields.find(({ type }) => type === 'radio').options, ['Normal', 'Urgent']);
    assert.deepEqual(info.fields.find(({ type }) => type === 'dropdown').options, ['North', 'South']);
    if (name === 'unicode') assert.match(field.value, /d’Ångström — Ελληνικά/u);
  }
  if (name === 'flattened') assert.deepEqual(info.fields, []);
}

async function fillForm({ fixture, bytes }) {
  const values = fixture.values ?? common;
  const result = await api.fillForm({ bytes, values });
  const reason = fixture.editFailure ?? (!fixture.values ? 'unsupported-field' : undefined);
  if (reason) return expectUnsupported({ result, reason });
  const output = valueOf({ result });
  assertNewBytes({ output, input: bytes });
  const saved = valueOf({ result: await api.inspect({ bytes: output }) });
  checkSavedFields({ saved, fixture, values });
  const flattened = valueOf({ result: await api.fillForm({ bytes, values, flatten: true }) });
  const doc = await savedDocument({ result: { kind: 'ok', value: flattened }, bytes, pageCount: fixture.pages });
  for (const page of doc.getPages()) assert.equal(page.node.Annots()?.size() ?? 0, 0);
  const info = valueOf({ result: await api.inspect({ bytes: flattened }) });
  assert.equal(info.fields.length, 0);
  const [page] = valueOf({ result: await api.extractText({ bytes: flattened, pages: [1] }) });
  assert.match(page.text, /It's synthetic — Ελληνικά/u);
  if (fixture.pages === 3) assert.match(page.text, /Southern region/u);
}

async function merge({ fixture, bytes }) {
  const result = await api.merge({ files: [{ bytes }, { bytes }] });
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  const doc = await savedDocument({ result, bytes, pageCount: fixture.pages * 2 });
  assert.equal(doc.getForm().getFields().length, 0);
  if (fixture.values) {
    const first = valueOf({ result: await api.extractText({ bytes: result.value, pages: [1] }) });
    assert.match(first[0].text, fixture.xfa ? /^XFA-like form - page 1/u : /Synthetic/u);
  }
}

async function split({ fixture, bytes }) {
  const last = fixture.pages ?? 1;
  const result = await api.split({ bytes, ranges: [{ start: last, end: last }, { start: 1, end: last }] });
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  const outputs = valueOf({ result });
  assert.equal(outputs.length, 2);
  for (const [index, output] of outputs.entries()) {
    const doc = await savedDocument({ result: { kind: 'ok', value: output }, bytes, pageCount: index ? last : 1 });
    if (fixture.angles) assert.equal(doc.getPage(0).getRotation().angle, fixture.angles[index ? 0 : last - 1]);
  }
}

async function extractText({ name, fixture, bytes }) {
  const result = await api.extractText({ bytes });
  const reason = fixture.readFailure ?? (fixture.scanned ? 'no-text-layer' : undefined);
  if (reason) return expectUnsupported({ result, reason });
  const pages = valueOf({ result });
  assert.equal(pages.length, fixture.pages);
  assert.match(pages.at(-1).text, new RegExp(`page ${fixture.pages}`, 'u'));
  if (name === 'embedded') assert.match(pages[0].text, /Ångström — Ελληνικά — Кириллица/u);
  if (fixture.pages > 1) {
    const selected = valueOf({ result: await api.extractText({ bytes, pages: [fixture.pages, 1] }) });
    assert.deepEqual(selected.map(({ page }) => page), [fixture.pages, 1]);
  }
}

async function addImage({ fixture, bytes }) {
  const image = scanImage();
  const before = Buffer.from(image);
  const result = await api.addImage({ bytes, image, format: 'png', page: 1, x: 40, y: 50, width: 100, height: 110 });
  assert.deepEqual(image, before);
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  const doc = await savedDocument({ result, bytes, pageCount: fixture.pages });
  assert.match(doc.getPage(0).node.Resources().toString(), /\/XObject/u);
}

async function rotate({ fixture, bytes }) {
  const result = await api.rotate({ bytes, pages: [1], degrees: 90 });
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  const doc = await savedDocument({ result, bytes, pageCount: fixture.pages });
  assert.equal(doc.getPage(0).getRotation().angle, ((fixture.angles?.[0] ?? 0) + 90) % 360);
}

async function reorder({ fixture, bytes }) {
  const pages = Array.from({ length: fixture.pages ?? 1 }, (_, index) => (fixture.pages ?? 1) - index);
  const result = await api.reorder({ bytes, pages });
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  const doc = await savedDocument({ result, bytes, pageCount: fixture.pages });
  if (fixture.angles) assert.deepEqual(doc.getPages().map((page) => page.getRotation().angle), [...fixture.angles].reverse());
  if (fixture.values) assert.ok(doc.getForm().getFields().some((field) => field.getName() === 'sample.name'));
  if (!fixture.scanned) {
    const [first] = valueOf({ result: await api.extractText({ bytes: result.value, pages: [1] }) });
    assert.match(first.text, new RegExp(`page ${fixture.pages}`, 'u'));
  }
}

async function deletePages({ name, fixture, bytes }) {
  const result = await api.deletePages({ bytes, pages: [1] });
  if (fixture.editFailure) return expectUnsupported({ result, reason: fixture.editFailure });
  if (fixture.pages === 1) return assert.equal(result.kind, 'invalid-input');
  const doc = await savedDocument({ result, bytes, pageCount: fixture.pages - 1 });
  if (name === 'multi-page') {
    assert.deepEqual(doc.getForm().getFields().map((field) => field.getName()), ['sample.name', 'second.notes', 'second.labels']);
    assert.equal(doc.getForm().getTextField('sample.name').acroField.getWidgets().length, 1);
  }
  const [first] = valueOf({ result: await api.extractText({ bytes: result.value, pages: [1] }) });
  assert.match(first.text, /page 2/u);
}

const operations = { inspect, fillForm, merge, split, extractText, addImage, rotate, reorder, deletePages };
for (const [name, fixture] of Object.entries(fixtures)) {
  test(name, async (t) => {
    const bytes = await readFixture({ name });
    const original = bytes.slice();
    for (const [id, run] of Object.entries(operations)) {
      await t.test(id, async () => {
        try { await run({ name, fixture, bytes }); }
        finally { assert.deepEqual(bytes, original, 'The input bytes changed'); }
      });
    }
  });
}

test('invalid inputs and an unavailable glyph return typed outcomes', async () => {
  const bytes = await readFixture({ name: 'simple' });
  const original = bytes.slice();
  expectUnsupported({ result: await api.fillForm({ bytes, values: { 'sample.name': '漢字' } }), reason: 'unsupported-glyph' });
  for (const result of [
    await api.fillForm({ bytes, values: { 'sample.region': 'Unknown' } }),
    await api.fillForm({ bytes, values: { 'not-a-field': false } }),
    await api.extractText({ bytes, pages: [0] }),
    await api.rotate({ bytes, pages: [1, 1], degrees: 90 }),
    await api.split({ bytes, ranges: [{ start: 1, end: 2 }] }),
    await api.merge({ files: [] }),
    await api.addImage({ bytes, image: new Uint8Array(), format: 'jpeg', page: 1, x: 1, y: 1, width: 1, height: 1 }),
  ]) assert.equal(result.kind, 'invalid-input');
  assert.deepEqual(bytes, original);
});

function measureInk(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  let left = width, right = -1, pixels = 0;
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4] >= 128) continue;
    const x = i % width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    pixels++;
  }
  assert.ok(pixels > 0, 'The rendered mark must not be blank');
  return { width: right - left + 1, pixels };
}

const signatureFontFiles = {
  'Great Vibes': new URL('../../assets/signature-fonts/GreatVibes-Regular.ttf', import.meta.url),
  Allura: new URL('../../assets/signature-fonts/Allura-Regular.ttf', import.meta.url),
  Sacramento: new URL('../../assets/signature-fonts/Sacramento-Regular.ttf', import.meta.url),
};

async function signatureInk(bytes) {
  const { load } = await loadNodePdf();
  const task = load({ bytes });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(viewport.width, viewport.height);
    try {
      await page.render({ canvas, viewport, background: '#ffffff' }).promise;
      return measureInk(canvas);
    } finally {
      canvas.width = canvas.height = 1;
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

test('signed copies render all letters of typed marks in every signature font', async (t) => {
  const size = [1152, 160];
  const box = { x: 0.03125, y: 0.125, width: 0.9375, height: 0.75 };
  const source = await PDFDocument.create();
  source.addPage(size);
  const bytes = await source.save();
  const at = '2026-01-01T00:00:00.000Z';
  for (const style of pdfSignatureFonts) {
    const fontBytes = await readFile(signatureFontFiles[style]);
    for (const [sample, name] of [
      ['reported name', 'Leon Aburime'],
      ['full alphabet', 'abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
    ]) {
      await t.test(`${style}: ${sample}`, async () => {
        const signed = valueOf({ result: await api.signCopy({ bytes,
          fields: [{ ...box, id: 'mark', page: 1, kind: 'signature', signer: name, required: true,
            value: { kind: 'mark', appearanceId: 'typed', at } }],
          appearances: { typed: { kind: 'type', font: style, name, initials: 'AB' } },
          certificate: { id: 'test', sourceHash: '0'.repeat(64), finalizedAt: at },
        }) });

        const reference = await PDFDocument.create();
        reference.registerFontkit(fontkit);
        const font = await reference.embedFont(fontBytes, { subset: false });
        const expectedSize = Math.min((size[0] * box.width - 6) / font.widthOfTextAtSize(name, 1), 48);
        reference.addPage(size).drawText(name, { x: size[0] * box.x + 3, y: 60, size: expectedSize, font });
        const expected = await signatureInk(await reference.save());
        const actual = await signatureInk(signed);
        assert.ok(Math.abs(actual.width - expected.width) <= 1, `Ink width ${actual.width}px, expected ${expected.width}px`);
        assert.ok(Math.abs(actual.pixels - expected.pixels) <= expected.pixels * 0.02,
          `Ink coverage ${actual.pixels} pixels, expected ${expected.pixels} pixels`);
      });
    }
  }
});
