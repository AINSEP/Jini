import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { test } from 'vitest';
import { createMammothDocumentTextExtractor } from '../../plugins/document-text/mammoth.js';
import { tinyDocx } from '../fixtures/document-text.js';

test('the media library reads native Word equations in their original sentence', async () => {
  const doc = await JSZip.loadAsync(tinyDocx);
  const path = 'word/document.xml';
  const xml = await doc.file(path)!.async('string');
  doc.file(path, xml.replace('</w:p>',
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">' +
    '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>'));
  const bytes = await doc.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  const extractor = createMammothDocumentTextExtractor({ archiveReader: {
    async *entries({ archive }) {
      const zip = await JSZip.loadAsync(archive);
      for (const file of Object.values(zip.files)) {
        const data = await file.async('nodebuffer');
        yield { entryPath: file.name, kind: file.dir ? 'directory' : 'file',
          compressedSize: data.length, declaredSize: data.length, async *openReadStream() { yield data; } };
      }
    },
  } });
  const result = await extractor.extract({ bytes, limits: { maxPages: 2, maxCharacters: 1000 } });
  assert.equal(result.text.trim(), 'Hello Library$\\frac{a}{b}$');
});
