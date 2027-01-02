import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { missingPackage } from '@jini-ai/core/optional-peer';
import { test } from 'vitest';
import { createUnpdfDocumentTextExtractor } from '../../plugins/document-text/unpdf.js';
import { createMammothDocumentTextExtractor } from '../../plugins/document-text/mammoth.js';
import { mammothText, WordWorkerRefusal } from '../../plugins/document-text/mammoth-text.js';
import { DocumentTextExtractionError } from '../../document-text.js';
import { MediaValidationError } from '../../types.js';
import { tinyDocx, fixtureArchiveReader } from '../fixtures/document-text.js';

const limits = { maxPages: 2, maxCharacters: 100 };

test('optional libraries are lazy and missing peers produce typed install guidance', async () => {
  let loads = 0;
  const loadModule = async () => { loads++; throw new Error('module missing'); };
  const extractors = [createUnpdfDocumentTextExtractor({}, { loadModule }),
    createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, { loadModule })];
  assert.equal(loads, 0);
  for (const [i, extractor] of extractors.entries()) {
    const install = ['unpdf', 'mammoth'][i];
    await assert.rejects(extractor.extract({ bytes: tinyDocx, limits }), (error: unknown) => {
      assert.ok(error instanceof DocumentTextExtractionError);
      assert.equal(error.code, 'DOCUMENT_TEXT_UNAVAILABLE');
      assert.equal(error.install, install);
      assert.equal(error.message, `extraction unavailable — install ${install}`);
      return true;
    });
  }
  assert.equal(loads, 2);
});

test('PDF visits only bounded pages, cleans up and reports omitted pages', async () => {
  const visited: number[] = [];
  let destroyed = 0;
  let cleaned = 0;
  const extractor = createUnpdfDocumentTextExtractor({}, { loadModule: async () => ({
    async getDocumentProxy(bytes, options) {
      assert.equal(options.isEvalSupported, false);
      assert.equal(options.useWorkerFetch, false);
      assert.equal(options.useWasm, false);
      assert.notEqual(bytes, tinyDocx);
      return { numPages: 3, async getPage(number) {
        visited.push(number);
        return { async getTextContent() { return { items: [{ str: `page${number}`, hasEOL: true }] }; }, cleanup() { cleaned++; } };
      }, loadingTask: { async destroy() { destroyed++; } } };
    },
  }) });
  assert.deepEqual(await extractor.extract({ bytes: tinyDocx, limits }), {
    text: 'page1\n\npage2\n', truncated: true, pagesRead: 2, totalPages: 3 });
  assert.deepEqual(visited, [1, 2]);
  assert.equal(cleaned, 2);
  assert.equal(destroyed, 1);
});

test('PDF character cap preserves Unicode and destroys the document on parser failure', async () => {
  let destroyed = 0;
  let fail = false;
  const extractor = createUnpdfDocumentTextExtractor({}, { loadModule: async () => ({ async getDocumentProxy() {
    return { numPages: 1, async getPage() { return {
      async getTextContent() { if (fail) throw new Error('invalid PDF'); return { items: [{ str: 'a🙂b' }] }; }, cleanup() {},
    }; }, loadingTask: { async destroy() { destroyed++; } } };
  } }) });
  assert.deepEqual(await extractor.extract({ bytes: tinyDocx, limits: { ...limits, maxCharacters: 2 } }), {
    text: 'a', truncated: true, pagesRead: 1, totalPages: 1 });
  fail = true;
  await assert.rejects(extractor.extract({ bytes: tinyDocx, limits }), (error: unknown) =>
    error instanceof DocumentTextExtractionError && error.code === 'DOCUMENT_TEXT_FAILED');
  assert.equal(destroyed, 2);
});

test('DOCX returns capped raw text and reuses archive validation before parsing', async () => {
  let calls = 0;
  const extractor = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, { loadModule: async () => ({ default: {
    async extractRawText(input) {
      calls++;
      assert.deepEqual(input.buffer, tinyDocx);
      return { value: 'Hello 🙂 Library\n\n' };
    },
  } }) });
  assert.deepEqual(await extractor.extract({ bytes: tinyDocx, limits: { ...limits, maxCharacters: 7 } }), { text: 'Hello ', truncated: true });
  await assert.rejects(extractor.extract({ bytes: Buffer.from('not a zip'), limits }), MediaValidationError);
  assert.equal(calls, 1);
});

test('Word parser failures are typed and archive expansion bombs never reach the parser', async () => {
  const extractor = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, { loadModule: async () => ({
    async extractRawText() { throw new Error('invalid Word document'); },
  }) });
  await assert.rejects(extractor.extract({ bytes: tinyDocx, limits }), (error: unknown) =>
    error instanceof DocumentTextExtractionError && error.code === 'DOCUMENT_TEXT_FAILED');
  let calls = 0;
  const bomb = createMammothDocumentTextExtractor({ archiveReader: { async *entries() {
    yield { kind: 'file', entryPath: 'word/document.xml', declaredSize: 40 * 1024 * 1024 + 1,
      compressedSize: 1, async *openReadStream() { throw new Error('must reject before decompressing'); } };
  } } }, { loadModule: async () => ({ async extractRawText() { calls++; return { value: '' }; } }) });
  await assert.rejects(bomb.extract({ bytes: tinyDocx, limits }), MediaValidationError);
  assert.equal(calls, 0);
});

test('an already cancelled Word text request never loads or runs the optional parser', async () => {
  let loads = 0;
  const extractor = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, {
    loadModule: async () => { loads++; throw new Error('unexpected Mammoth module load'); },
  });
  const controller = new AbortController();
  const cause = new Error('Word preview cancelled');
  controller.abort(cause);
  await assert.rejects(extractor.extract({ bytes: tinyDocx, limits }, { signal: controller.signal }), error => error === cause);
  assert.equal(loads, 0);
});

test('a live Word text signal lets the parse finish, and a cancel during parsing is reported as a typed failure carrying the reason', async () => {
  const live = new AbortController();
  const extractor = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, { loadModule: async () => ({
    async extractRawText() { return { value: 'Kept text' }; },
  }) });
  assert.deepEqual(await extractor.extract({ bytes: tinyDocx, limits }, { signal: live.signal }), { text: 'Kept text', truncated: false });
  const midParse = new AbortController();
  const reason = new Error('Word preview cancelled mid-parse');
  const cancelling = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader }, { loadModule: async () => ({
    async extractRawText() { midParse.abort(reason); return { value: 'discarded' }; },
  }) });
  await assert.rejects(cancelling.extract({ bytes: tinyDocx, limits }, { signal: midParse.signal }), (error: unknown) =>
    error instanceof DocumentTextExtractionError && error.code === 'DOCUMENT_TEXT_FAILED' && error.cause === reason);
});

test('PDF options refuse evaluated code and XFA forms, as the file processor does', async () => {
  let seen: Record<string, unknown> = {};
  const extractor = createUnpdfDocumentTextExtractor({}, { loadModule: async () => ({ async getDocumentProxy(_bytes, options) {
    seen = options;
    return { numPages: 0, async getPage() { throw new Error('no pages'); }, loadingTask: { async destroy() {} } };
  } }) });
  await extractor.extract({ bytes: tinyDocx, limits });
  assert.deepEqual(seen, { isEvalSupported: false, enableXfa: false, useSystemFonts: false, disableFontFace: true,
    useWorkerFetch: false, useWasm: false, maxImageSize: 0 });
});

// REGRESSION: a loader that names the imported subpath was treated as a broken install.
test('a missing pdf.js is recognised by package name or subpath, a broken one is not', () => {
  const missing = (message: string) => missingPackage({ cause: Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' }), packages: ['pdfjs-dist'] });
  assert.equal(missing("Cannot find package 'pdfjs-dist' imported from /app"), 'pdfjs-dist');
  assert.equal(missing("Cannot find module 'pdfjs-dist/legacy/build/pdf.worker.mjs'"), 'pdfjs-dist');
  assert.equal(missing("Cannot find package 'other' imported from /node_modules/pdfjs-dist/x.mjs"), undefined);
  assert.equal(missingPackage({ cause: new Error("Cannot find package 'pdfjs-dist'"), packages: ['pdfjs-dist'] }), undefined);
});

// REGRESSION: this path parsed Word files in the caller's thread, without the file processor's limits.
test('Word text has the file processor input limit and parses in a worker that cancellation stops', async () => {
  const extractor = createMammothDocumentTextExtractor({ archiveReader: fixtureArchiveReader });
  await assert.rejects(extractor.extract({ bytes: new Uint8Array(64 * 1024 * 1024 + 1), limits }), (error: unknown) =>
    error instanceof MediaValidationError && /64 MiB/.test(error.message));
  const controller = new AbortController();
  const reason = new Error('Word preview cancelled');
  const running = mammothText({ bytes: tinyDocx, maximum: 1000 }, controller.signal);
  controller.abort(reason);
  await assert.rejects(running, error => error === reason);
  await assert.rejects(mammothText({ bytes: tinyDocx, maximum: 3 }), (error: unknown) => error instanceof WordWorkerRefusal && error.reason === 'size');
  assert.equal(await mammothText({ bytes: tinyDocx, maximum: 1000 }), 'Hello Library\n\n');
});

test('the generated Word files match the file processor they come from', async () => {
  for (const name of ['docx-equations.ts', 'mammoth-text.ts', 'mammoth-text-worker.ts']) {
    const copy = await readFile(new URL(`../../plugins/document-text/${name}`, import.meta.url), 'utf8');
    const source = await readFile(new URL(`../../../../../file-processor/src/read/${name}`, import.meta.url), 'utf8');
    assert.equal(copy.slice(copy.indexOf('\n') + 1), source);
  }
});
