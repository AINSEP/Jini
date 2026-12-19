import { it, expect, vi } from 'vitest';
import { createFileReader } from '../src/base/index.js';
import { docxExtractor, readWordText } from '../src/read/docx.js';
import { docxExporter } from '../src/write/docx.js';

// A real compound file with a directory, FAT and two eight-sector streams.
function binaryWord() {
  const bytes = Buffer.alloc(19 * 512);
  bytes.write('d0cf11e0a1b11ae1', 'hex');
  bytes.writeUInt16LE(9, 30);
  bytes.writeUInt16LE(6, 32);
  bytes.writeUInt32LE(1, 44);
  bytes.writeUInt32LE(1, 48);
  bytes.writeUInt32LE(4096, 56);
  bytes.writeInt32LE(-2, 60);
  bytes.writeInt32LE(-2, 68);
  bytes.fill(255, 80, 1024);
  bytes.writeInt32LE(-3, 512);
  for (let i = 1; i <= 17; i++) bytes.writeInt32LE(i % 8 === 1 ? -2 : i + 1, 512 + i * 4);
  for (const [i, name] of ['Root Entry', 'WordDocument', '0Table'].entries()) {
    const offset = 1024 + 128 * i;
    bytes.write(name, offset, 'utf16le');
    bytes.writeUInt16LE(name.length * 2 + 2, offset + 64);
    bytes[offset + 66] = i ? 2 : 5;
    bytes.writeInt32LE(-1, offset + 68);
    bytes.writeInt32LE(i === 1 ? 2 : -1, offset + 72);
    bytes.writeInt32LE(i ? -1 : 1, offset + 76);
    bytes.writeInt32LE(i ? 8 * i - 6 : -2, offset + 116);
    bytes.writeInt32LE(i ? 4096 : 0, offset + 120);
  }
  const body = bytes.subarray(1536);
  body.writeUInt16LE(0xa5ec);
  body.writeUInt32LE(1024, 24);
  body.writeUInt32LE(5, 76);
  body.write('Hello', 1024, 'utf16le');
  const table = body.subarray(4096);
  table[0] = 2;
  table.writeUInt32LE(16, 1);
  table.writeUInt32LE(5, 9);
  table.writeUInt32LE(1024, 15);
  return bytes;
}

it('reads the entire Word body across page boundaries and refuses oversized UTF-8', async () => {
  const { bytes } = await docxExporter.write({ document: [{ kind: 'paragraph', text: 'é' }, { kind: 'paragraph', text: 'end' }], limits: {} });
  const input = { bytes, format: 'docx' as const };
  expect(await readWordText({ ...input, limits: { maxLines: 1 } })).toBe('é\n\nend\n\n');
  await expect(readWordText({ ...input, limits: { maxOutputBytes: 8 } })).rejects.toMatchObject({ code: 'too_large' });
  await expect(readWordText({ ...input, limits: { maxInputBytes: 1 } })).rejects.toMatchObject({ code: 'too_large' });
});

it('uses WordExtractor paragraph separators and checks the whole DOCX UTF-8 body', async () => {
  const { bytes } = await docxExporter.write({
    document: ['é', '', 'tail'].map(text => ({ kind: 'paragraph', text })), limits: {},
  });
  const input = { bytes, format: 'docx' as const, docxText: 'word-extractor' as const };
  expect(await readWordText({ ...input, limits: { maxLines: 1, maxOutputBytes: 9 } })).toBe('é\n\ntail\n');
  await expect(readWordText({ ...input, limits: { maxOutputBytes: 8 } })).rejects.toMatchObject({ code: 'too_large' });
  await expect(readWordText({ ...input, maxCharacters: 8 })).resolves.toBe('é\n\ntail\n');
  await expect(readWordText({ ...input, maxCharacters: 7 })).rejects.toMatchObject({ code: 'too_large' });
});

it('reads and caps binary Word body text', async () => {
  const input = { bytes: binaryWord(), format: 'doc' as const };
  expect(await readWordText(input)).toBe('Hello');
  await expect(readWordText({ ...input, limits: { maxOutputBytes: 4 } })).rejects.toMatchObject({ code: 'too_large' });
});

it.each([0, 30, 32, 44, 64, 72])('rejects hostile OLE field at %i', async offset => {
  const bytes = binaryWord();
  bytes.writeUInt32LE(0xffffffff, offset);
  await expect(readWordText({ bytes, format: 'doc' })).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining('OLE') });
});

it('reads legacy Word attachments and returns specific typed OLE failures', async () => {
  const reader = createFileReader({ roots: {} }, { extractors: [docxExtractor] });
  const bytes = binaryWord();
  const read = () => reader.read({ attachmentId: 'file' }, {
    attachments: { resolveAttachment: () => ({ bytes, name: 'legacy.doc' }) },
  });
  expect(await read()).toMatchObject({ ok: true, content: { kind: 'text', text: 'Hello' } });
  bytes.writeUInt32LE(0xffffffff, 64);
  expect(await read()).toMatchObject({
    ok: false, code: 'denied', message: 'The legacy Word file has an invalid OLE header or sector count.',
  });
});

it('preserves cancellation while a legacy Word worker is running', async () => {
  const controller = new AbortController();
  const stop = new Error('Drop the result of this Word read.');
  const reading = readWordText({ bytes: binaryWord(), format: 'doc' }, { signal: controller.signal });
  controller.abort(stop);
  await expect(reading).rejects.toBe(stop);
});

it('terminates a legacy Word read when its worker exceeds the deadline', async () => {
  const bytes = binaryWord();
  // Point the body sector to itself so its allocation chain cannot reach a normal terminator.
  bytes.writeInt32LE(2, 512 + 2 * 4);
  vi.useFakeTimers();
  try {
    const reading = readWordText({ bytes, format: 'doc' });
    const refusal = expect(reading).rejects.toMatchObject({
      code: 'too_large', message: 'Legacy Word extraction exceeded its time limit.',
    });
    vi.advanceTimersByTime(12_000);
    await refusal;
  } finally {
    vi.useRealTimers();
  }
});
