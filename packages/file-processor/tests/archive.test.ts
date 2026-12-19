import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { guardOfficeArchive } from '../src/base/index.js';

async function archive(names: string[], text = 'x') {
  const zip = new JSZip();
  for (const name of names) zip.file(name, text, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

it.each(['../part', 'x/./part', 'x//part', 'x/%2e%2e/part', '/part', 'a\\part'])('denies unsafe part %s', async name => {
  const bytes = await archive([name]);
  await expect(guardOfficeArchive({ bytes })).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining('unsafe path') });
});

it('rejects shadow parts and excessive directory counts', async () => {
  const duplicate = await archive(['word/a', 'WORD/A']);
  await expect(guardOfficeArchive({ bytes: duplicate })).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining('duplicate') });
  const bytes = await archive(Array.from({ length: 2049 }, (_, i) => String(i)), '');
  await expect(guardOfficeArchive({ bytes })).rejects.toMatchObject({ code: 'too_large', message: expect.stringContaining('too many') });
});

it('rejects bombs and enforces input and inflated budgets independently', async () => {
  const bomb = await archive(['a'], 'x'.repeat(200000));
  await expect(guardOfficeArchive({ bytes: bomb })).rejects.toMatchObject({ code: 'too_large', message: expect.stringContaining('100:1') });
  const bytes = await archive(['a', 'b']);
  for (const limits of [{ maxInputBytes: 1 }, { maxExpandedBytes: 1 }]) {
    await expect(guardOfficeArchive({ bytes, limits })).rejects.toMatchObject({ code: 'too_large' });
  }
});

it.each([['docx', 'word/document.xml'], ['xlsx', 'xl/workbook.xml'], ['pptx', 'ppt/presentation.xml']] as const)(
  'requires every %s package part', async (format, main) => {
    const names = ['[Content_Types].xml', '_rels/.rels', main];
    for (const missing of names) {
      const bytes = await archive(names.filter(path => path !== missing));
      await expect(guardOfficeArchive({ bytes, format })).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining(missing) });
    }
    const clean = await guardOfficeArchive({ bytes: await archive(names), format });
    expect(await (await JSZip.loadAsync(clean)).file(main)?.async('string')).toBe('x');
  });

it('rejects exact duplicate names before a ZIP reader can overwrite the first part', async () => {
  // JSZip replaces duplicate names when building, so rename an existing equal-length part in the bytes.
  const bytes = await archive(['first-entry', 'other-entry']);
  const original = Buffer.from('other-entry');
  const first = bytes.indexOf(original);
  const last = bytes.lastIndexOf(original);
  expect(last).toBeGreaterThan(first);
  bytes.write('first-entry', first);
  bytes.write('first-entry', last);
  await expect(guardOfficeArchive({ bytes })).rejects.toMatchObject({
    code: 'denied', message: 'The Office archive contains duplicate parts.',
  });
});

it('verifies actual inflation against the declared size', async () => {
  const bytes = await archive(['part'], 'Actual text.');
  const directory = bytes.indexOf(Buffer.from('504b0102', 'hex'));
  expect(directory).toBeGreaterThan(0);
  bytes.writeUInt32LE(9, directory + 24);
  await expect(guardOfficeArchive({ bytes })).rejects.toMatchObject({
    code: 'denied', message: 'An Office part does not match its declared size.',
  });
});
