import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardedFileReader, createNodeGuardedReaderFilesystem, FsFilePathError } from '@jini-ai/platform/fs';
import { buildFileReadTool, createFileReader, FileProcessingError, readGuardedText, type AttachmentReader, type OpenGuardedRoot } from '../src/base/index.js';
import { combineDenyRules } from '../src/base/guards.js';

const openGuardedRoot: OpenGuardedRoot = (request, options) =>
  createGuardedFileReader({ ...request, filesystem: createNodeGuardedReaderFilesystem({}) }, options);
const folders: string[] = [];
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jini-file-test-'));
  folders.push(dir);
  return dir;
}
afterEach(() => folders.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const blankPdf = await PDFDocument.create();
blankPdf.addPage();
const pdf = await blankPdf.save();
function attachment(bytes: Uint8Array, name: string): AttachmentReader {
  return { resolveAttachment: ({ id }) => id === 'visible' ? { bytes, name, mime: 'text/plain' } : undefined };
}

describe('general file reader', () => {
  it('pages bounded text and keeps multiline secret redaction across page boundaries', async () => {
    const reader = createFileReader({ roots: {} }, { limits: { maxLines: 2 } });
    const source = { attachmentId: 'visible' };
    const options = { attachments: attachment(Buffer.from('one\ntwo\nthree'), 'notes.txt') };
    expect(await reader.read(source, options)).toMatchObject({
      ok: true, content: { kind: 'text', text: 'one\ntwo', nextCursor: '2' },
    });
    expect(await reader.read({ ...source, cursor: '2' }, options)).toMatchObject({
      ok: true, content: { kind: 'text', text: 'three' },
    });
    const secret = '-----BEGIN PRIVATE KEY-----\nwicked-secret\n-----END PRIVATE KEY-----';
    const redacted = await reader.read(source, { attachments: attachment(Buffer.from(secret), 'notes.txt') });
    expect(redacted).toMatchObject({ ok: true, content: { text: expect.stringMatching(/REDACTED/) } });
    expect(JSON.stringify(redacted)).not.toContain('wicked-secret');
  });

  it('reads more than 100 CSV rows with default limits', async () => {
    const reader = createFileReader({ roots: {} });
    const rows = Array.from({ length: 150 }, (_, index) => [String(index)]);
    const csv = ['ID', ...rows.map(([id]) => id)].join('\n');
    const result = await reader.read({ attachmentId: 'visible' }, {
      attachments: attachment(Buffer.from(csv), 'table.csv'),
    });
    expect(result).toMatchObject({ ok: true, content: { kind: 'csv', header: ['ID'], rows } });
    expect(result.ok && result.content).not.toHaveProperty('nextCursor');
  });

  it('pages CSV data by logical rows and repeats the header', async () => {
    const reader = createFileReader({ roots: {} }, { limits: { maxRows: 1 } });
    const source = { attachmentId: 'visible' };
    const options = { attachments: attachment(Buffer.from('Name,Notes\nAda,"first\nsecond"\nLin,yes'), 'table.csv') };
    expect(await reader.read(source, options)).toMatchObject({
      ok: true, content: { kind: 'csv', header: ['Name', 'Notes'], rows: [['Ada', 'first\nsecond']], nextCursor: '1' },
    });
    expect(await reader.read({ ...source, cursor: '1' }, options)).toMatchObject({
      ok: true, content: { kind: 'csv', header: ['Name', 'Notes'], rows: [['Lin', 'yes']] },
    });
  });

  it.each([
    { blankRecords: 'keep', rows: [['api_key: synthetic-value', '001'], [''], [''], ['last\r\nline', '  ']] },
    { blankRecords: 'skip', rows: [['api_key: synthetic-value', '001'], [''], ['last\r\nline', '  ']] },
  ] as const)('imports raw CSV with blank records set to $blankRecords', async ({ blankRecords, rows }) => {
    const reader = createFileReader({ roots: {} }, { cellMode: 'raw', csv: { blankRecords } });
    const bytes = Buffer.from('\uFEFFName,Notes\r\napi_key: synthetic-value,001\r\n\r\n""\r\n"last\r\nline",  \r\n');
    const result = await reader.read({ attachmentId: 'visible' }, { attachments: attachment(bytes, 'data.csv') });
    expect(result).toEqual({
      ok: true, name: 'data.csv', mime: 'text/csv', size: bytes.length,
      content: { kind: 'csv', header: ['Name', 'Notes'], rows },
    });
  });

  it('preserves empty records across CSV page boundaries without adding a final row', async () => {
    const reader = createFileReader({ roots: {} }, {
      cellMode: 'raw', csv: { blankRecords: 'keep' }, limits: { maxRows: 1 },
    });
    const source = { attachmentId: 'visible' };
    const options = { attachments: attachment(Buffer.from('\n\nlast\n'), 'data.csv') };
    expect(await reader.read(source, options)).toMatchObject({
      ok: true, content: { kind: 'csv', header: [''], rows: [['']], nextCursor: '1' },
    });
    const final = await reader.read({ ...source, cursor: '1' }, options);
    expect(final).toMatchObject({ ok: true, content: { kind: 'csv', header: [''], rows: [['last']] } });
    expect(final).not.toHaveProperty('content.nextCursor');
  });

  it.each([
    { rules: { maxRecordBytes: 5 }, message: 'A CSV record exceeds the input byte limit.' },
    { rules: { maxCellChars: 1 }, message: 'A CSV field exceeds the text length limit.' },
  ])('enforces raw CSV record and field budgets when $message', async ({ rules, message }) => {
    const reader = createFileReader({ roots: {} }, { cellMode: 'raw', csv: { blankRecords: 'keep', ...rules } });
    const options = { attachments: attachment(Buffer.from('A,B\r\n"éé"\r\n'), 'data.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toEqual({ ok: false, code: 'too_large', message });
  });

  it('reports malformed CSV rather than suggesting password protection', async () => {
    const reader = createFileReader({ roots: {} });
    const options = { attachments: attachment(Buffer.from('Name,Notes\nAda,"unclosed'), 'data.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toEqual({
      ok: false, code: 'denied', message: 'The CSV contains malformed quoted fields at line 2 (delimiter ",").',
    });
  });

  it.each(['semicolon', 'tab', 'pipe'])('detects the delimiter in a %s-separated CSV', async format => {
    const reader = createFileReader({ roots: {} });
    const bytes = readFileSync(new URL('./fixtures/' + format + '.csv', import.meta.url));
    const options = { attachments: attachment(bytes, format + '.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toMatchObject({
      ok: true, mime: 'text/csv', content: { kind: 'csv', header: ['Name', 'Status'], rows: [['Ada', 'ready'], ['Lin', 'waiting']] },
    });
  });

  it('infers a CSV without a format hint after leading blank records', async () => {
    const reader = createFileReader({ roots: {} });
    const bytes = Buffer.from('\n\nName|Status\nAda|ready');
    const options = { attachments: attachment(bytes, 'table.txt') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toMatchObject({
      ok: true, mime: 'text/csv', content: { kind: 'csv', header: ['Name', 'Status'], rows: [['Ada', 'ready']] },
    });
  });

  it('detects a semicolon CSV with quoted commas, escaped quotes, a BOM and embedded CRLF', async () => {
    const reader = createFileReader({ roots: {} });
    const fixture = readFileSync(new URL('./fixtures/semicolon-quoted.csv', import.meta.url), 'utf8');
    const bytes = Buffer.from(fixture.replaceAll('\n', '\r\n'));
    const options = { attachments: attachment(bytes, 'quoted.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toMatchObject({
      ok: true, mime: 'text/csv',
      content: { kind: 'csv', header: ['Name', 'Notes'], rows: [['Ada', 'one,two,three\r\nfour,five;six'], ['Lin', 'seven,eight,"nine"']] },
    });
  });

  it('reads UTF-16 tab-separated CSV exports with a byte order mark', async () => {
    const reader = createFileReader({ roots: {} });
    const little = Buffer.from('\uFEFFCampaign\tClicks\r\nCafé\t12\r\nSpring\t7\r\n', 'utf16le');
    for (const bytes of [little, Buffer.from(little).swap16()]) {
      expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(bytes, 'report.csv') })).toMatchObject({
        ok: true, mime: 'text/csv', content: { kind: 'csv', header: ['Campaign', 'Clicks'], rows: [['Café', '12'], ['Spring', '7']] },
      });
    }
  });

  it('overrides the detected separator using the read_file delimiter option', async () => {
    const reader = createFileReader({ roots: {} });
    const bytes = readFileSync(new URL('./fixtures/semicolon.csv', import.meta.url));
    const attachments = attachment(bytes, 'table.csv');
    const tool = buildFileReadTool({ reader, policy: { authorize: () => 'allow' }, attachmentsForRun: () => attachments });
    const context = { executionId: 'call', principal: { id: 'user' }, signal: new AbortController().signal, run: { id: 'run' } };
    expect(await tool.handler({ ...context, input: { attachmentId: 'visible', delimiter: '|' } })).toMatchObject({
      ok: true, mime: 'text/csv', content: { kind: 'csv', header: ['Name;Status'], rows: [['Ada;ready'], ['Lin;waiting']] },
    });
    await expect(tool.handler({ ...context, input: { attachmentId: 'visible', delimiter: ':' } }))
      .rejects.toThrow('Use a comma, semicolon, tab or pipe CSV delimiter.');
  });

  it('reports the physical CSV line after a multiline field and skipped records', async () => {
    const reader = createFileReader({ roots: {} });
    const bytes = Buffer.from('Name;Notes\r\nAda;"first\r\nsecond"\r\n\r\n""\r\nLin;"unclosed');
    const options = { attachments: attachment(bytes, 'malformed.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toEqual({
      ok: false, code: 'denied', message: 'The CSV contains malformed quoted fields at line 6 (delimiter ";").',
    });
  });

  it('falls back to comma for a single-column CSV', async () => {
    const reader = createFileReader({ roots: {} });
    const options = { attachments: attachment(Buffer.from('Name\n"Ada;Lin|Sam"\n'), 'single.csv') };
    expect(await reader.read({ attachmentId: 'visible' }, options)).toMatchObject({
      ok: true, mime: 'text/csv', content: { kind: 'csv', header: ['Name'], rows: [['Ada;Lin|Sam']] },
    });
  });

  it('sniffs mislabeled images and returns metadata without bytes', async () => {
    const reader = createFileReader({ roots: {} });
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(png, 'data.csv') })).toEqual({
      ok: true, name: 'data.csv', mime: 'image/png', size: png.length,
      content: { kind: 'image', width: 1, height: 1 },
    });
  });

  it('reads a JPEG file through the guarded root and returns only image metadata', async () => {
    const root = folder();
    const fixture = new URL('./fixtures/solid.jpg', import.meta.url);
    copyFileSync(fixture, join(root, 'photo'));
    const reader = createFileReader({ roots: { work: root } }, { openGuardedRoot });

    expect(await reader.read({ root: 'work', path: 'photo' })).toEqual({
      ok: true, name: 'photo', mime: 'image/jpeg', size: 286,
      content: { kind: 'image', width: 3, height: 2 },
    });
  });

  it('distinguishes missing optional formats from unrecognized binary', async () => {
    const reader = createFileReader({ roots: {} });
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(pdf, 'data.csv') })).toEqual({
      ok: false, code: 'unsupported_type', message: 'Reading PDF files is not turned on in this app.',
    });
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(Uint8Array.of(0, 1, 2), 'data.csv') })).toMatchObject({
      ok: false, code: 'unsupported_type',
    });
  });

  it('refuses escaping roots, including via symlinks, and denies sensitive filenames', async () => {
    const root = folder();
    const outside = folder();
    writeFileSync(join(root, '.env'), 'secret');
    writeFileSync(join(outside, 'notes.txt'), 'outside');
    symlinkSync(join(outside, 'notes.txt'), join(root, 'alias.txt'));
    const reader = createFileReader({ roots: { work: root } }, { openGuardedRoot });
    expect(await reader.read({ root: 'other', path: 'notes.txt' })).toMatchObject({ ok: false, code: 'outside_root' });
    expect(await reader.read({ root: 'work', path: '../notes.txt' })).toMatchObject({ ok: false, code: 'outside_root' });
    expect(await reader.read({ root: 'work', path: 'alias.txt' })).toMatchObject({ ok: false, code: 'outside_root' });
    expect(await reader.read({ root: 'work', path: '.env' })).toMatchObject({ ok: false, code: 'denied' });
  });

  it('enforces input and extractor output caps without exposing parser errors', async () => {
    const root = folder();
    const maxInputBytes = pdf.byteLength;
    writeFileSync(join(root, 'over.txt'), 'x'.repeat(maxInputBytes + 1));
    const extract = vi.fn(async () => ({ kind: 'pages' as const, pages: ['a', 'b'] }));
    const reader = createFileReader({ roots: { work: root } }, { openGuardedRoot, limits: { maxInputBytes, maxPages: 1 },
      extractors: [{ types: ['application/pdf'], extract }] });
    expect(await reader.read({ root: 'work', path: 'over.txt' })).toMatchObject({ ok: false, code: 'too_large' });
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(Buffer.alloc(maxInputBytes + 1), 'over.txt') })).toMatchObject({ ok: false, code: 'too_large' });
    expect(extract).not.toHaveBeenCalled();
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(pdf, 'renamed') })).toMatchObject({ ok: false, code: 'too_large' });
    extract.mockRejectedValueOnce(new Error('/private/host/secret'));
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(pdf, 'renamed') })).toEqual({
      ok: false, code: 'denied', message: 'The contents could not be read. Check that the file is intact and not password protected.',
    });
  });

  it('keeps typed attachment resolver errors private', async () => {
    const reader = createFileReader({ roots: {} });
    const attachments = { resolveAttachment: () => {
      throw new FileProcessingError({ code: 'denied', message: 'Private file at /host/uploads/account.csv' });
    } };
    expect(await reader.read({ attachmentId: 'visible' }, { attachments })).toEqual({
      ok: false, code: 'denied', message: 'The contents could not be read. Check that the file is intact and not password protected.',
    });
  });

  it('keeps typed extractor errors private while retaining the refusal code', async () => {
    const reader = createFileReader({ roots: {} }, { extractors: [{ types: ['application/pdf'], async extract() {
      throw new FileProcessingError({ code: 'too_large', message: 'Private document text from the failed PDF page' });
    } }] });
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(pdf, 'report.pdf') })).toEqual({
      ok: false, code: 'too_large', message: 'The file or its extracted content exceeds this app’s reading limits. Try a smaller file.',
    });
  });

  it('resolves attachment ids only in the conversation bound to the authenticated run', async () => {
    const conversationByRun = new Map([['run-a', 'conversation-a'], ['run-b', 'conversation-b']]);
    const reader = createFileReader({ roots: {} });
    const tool = buildFileReadTool({ reader, policy: { authorize: () => 'allow' },
      attachmentsForRun: ({ run }) => conversationByRun.get(run.id) === 'conversation-a'
        ? attachment(Buffer.from('private'), 'message.txt') : undefined });
    const context = { executionId: 'call', principal: { id: 'user' }, signal: new AbortController().signal };
    expect(await tool.handler({ ...context, run: { id: 'run-a' }, input: { attachmentId: 'visible' } }))
      .toMatchObject({ ok: true, content: { text: 'private' } });
    expect(await tool.handler({ ...context, run: { id: 'run-b' }, input: { attachmentId: 'visible' } }))
      .toMatchObject({ ok: false, code: 'unknown_attachment' });
    await expect(tool.handler({ ...context, run: { id: 'run-b' }, input: { attachmentId: 'visible', conversationId: 'conversation-a' } }))
      .rejects.toThrow(/conversationId/);
  });
});

it('reads raw text only for allowed paths inside the guarded root', () => {
  const rootPath = folder();
  const raw = 'name,value\nfirst,1\n';
  writeFileSync(join(rootPath, 'notes.csv'), raw);
  writeFileSync(join(rootPath, '.env'), 'blocked');
  const guard = { openGuardedRoot, denyRules: combineDenyRules(),
    limits: { maxFileBytes: 1024, binarySniffBytes: 128, maxListedFiles: 10, maxWalkDepth: 2, maxWalkEntries: 10 } };
  const read = (relativePath: string) => readGuardedText({ rootPath, relativePath }, { guard });
  expect(read('notes.csv')).toEqual({ content: raw, bytes: Buffer.byteLength(raw) });
  expect(() => read('.env')).toThrow(FsFilePathError);
  expect(() => read('../notes.csv')).toThrow(expect.objectContaining({ code: 'outside_root' }));
});

it('returns metadata for SVG bytes without returning XML or trusting the filename', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"></svg>');
  const reader = createFileReader({ roots: {} });
  expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(svg, 'mislabeled.txt') }))
    .toEqual({ ok: true, name: 'mislabeled.txt', mime: 'image/svg+xml', size: svg.length,
      content: { kind: 'image', width: 32, height: 24 } });
});

it('reports oversized SVG dimensions as metadata without rendering the image', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"></svg>');
  const reader = createFileReader({ roots: {} });
  expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(svg, 'large.svg') }))
    .toEqual({ ok: true, name: 'large.svg', mime: 'image/svg+xml', size: svg.length,
      content: { kind: 'image', width: 100_000, height: 100_000 } });
});

it('bounds output bytes without losing the next line', async () => {
  const reader = createFileReader({ roots: {} }, { limits: { maxOutputBytes: 90 } });
  const line = 'é'.repeat(20);
  const options = { attachments: attachment(Buffer.from(`${line}\n${line}`), 'multibyte.txt') };
  expect(await reader.read({ attachmentId: 'visible' }, options))
    .toMatchObject({ ok: true, content: { text: line, nextCursor: '1' } });
  expect(await reader.read({ attachmentId: 'visible', cursor: '1' }, options))
    .toMatchObject({ ok: true, content: { text: line } });
});

it('refuses denied attachment filenames without opening them as relative paths', async () => {
  const reader = createFileReader({ roots: {} });
  for (const name of ['.env', '../notes.txt', 'C:\\docs\\notes.txt']) {
    expect(await reader.read({ attachmentId: 'visible' }, { attachments: attachment(Buffer.from('hello'), name) }))
      .toMatchObject({ ok: false, code: 'denied' });
  }
});

it('pages CSV under the byte cap even when the row count budget has room', async () => {
  const reader = createFileReader({ roots: {} }, { limits: { maxOutputBytes: 120 } });
  const value = 'é'.repeat(20);
  const options = { attachments: attachment(Buffer.from(`Name,Value\nAda,${value}\nLin,${value}`), 'data.csv') };
  expect(await reader.read({ attachmentId: 'visible' }, options))
    .toMatchObject({ ok: true, content: { rows: [['Ada', value]], nextCursor: '1' } });
  expect(await reader.read({ attachmentId: 'visible', cursor: '1' }, options))
    .toMatchObject({ ok: true, content: { rows: [['Lin', value]] } });
});

it('reads and sniffs a regular file under a configured root', async () => {
  const root = folder();
  writeFileSync(join(root, 'sales.csv'), 'Region,Amount\nNorth,7');
  const reader = createFileReader({ roots: { workspace: root } }, { openGuardedRoot });
  expect(await reader.read({ root: 'workspace', path: 'sales.csv' })).toMatchObject({
    ok: true, name: 'sales.csv', mime: 'text/csv', content: { header: ['Region', 'Amount'], rows: [['North', '7']] },
  });
});

it('recognizes a comma table by its records when the filename has no CSV hint', async () => {
  const reader = createFileReader({ roots: {} });
  const options = { attachments: attachment(Buffer.from('Region,Amount\nNorth,7'), 'notes.txt') };
  expect(await reader.read({ attachmentId: 'visible' }, options)).toMatchObject({
    mime: 'text/csv', content: { header: ['Region', 'Amount'], rows: [['North', '7']] },
  });
});

it('refuses a local path without a host-composed filesystem guard', async () => {
  const root = folder();
  writeFileSync(join(root, 'notes.txt'), 'must not open without a filesystem guard');
  const reader = createFileReader({ roots: { root } });
  expect(await reader.read({ root: 'root', path: 'notes.txt' })).toEqual({
    ok: false, code: 'denied', message: 'Reading local paths requires a guarded filesystem binding from the host.',
  });
});

it('preserves raw CSV cells only on an explicitly configured reader', async () => {
  const name = 'data.csv';
  const text = 'Name,Email\nAda,"ada@example.com"\nLin,"lin@example.com"';
  const source = { attachmentId: 'visible' };
  const options = { attachments: attachment(Buffer.from(text), name) };
  const redacted = createFileReader({ roots: {} });
  const raw = createFileReader({ roots: {} }, { cellMode: 'raw', limits: { maxRows: 1 } });
  expect(JSON.stringify(await redacted.read(source, options))).not.toContain('ada@example.com');
  expect(await raw.read(source, options)).toEqual({
    ok: true, name, mime: 'text/csv', size: Buffer.byteLength(text),
    content: { kind: 'csv', header: ['Name', 'Email'], rows: [['Ada', 'ada@example.com']], nextCursor: '1' },
  });
  expect(await raw.read({ ...source, cursor: '1' }, options)).toMatchObject({
    ok: true, content: { rows: [['Lin', 'lin@example.com']] },
  });
  expect(await raw.read(source, { attachments: attachment(Buffer.from(text), '.env') })).toMatchObject({
    ok: false, code: 'denied',
  });
});

it('preserves text in host-picked metadata files while continuing to mask siblings and attachments', async () => {
  const root = folder();
  const text = '{"owner":"ada@example.com"}';
  const name = 'metadata.json';
  for (const file of [name, 'other.json', '.env']) writeFileSync(join(root, file), text);
  const reader = createFileReader({ roots: { work: root } }, {
    openGuardedRoot, unmaskedTextFiles: [{ root: 'work', path: name }, { root: 'work', path: '.env' }],
  });
  expect(await reader.read({ root: 'work', path: name })).toEqual({
    ok: true, name, mime: 'text/plain', size: Buffer.byteLength(text), content: { kind: 'text', text },
  });
  const sibling = await reader.read({ root: 'work', path: 'other.json' });
  expect(sibling).toMatchObject({ ok: true, content: { kind: 'text' } });
  expect(JSON.stringify(sibling)).not.toContain('ada@example.com');
  const attached = await reader.read({ attachmentId: 'visible' }, { attachments: attachment(Buffer.from(text), name) });
  expect(attached).toMatchObject({ ok: true, content: { kind: 'text' } });
  expect(JSON.stringify(attached)).not.toContain('ada@example.com');
  expect(await reader.read({ root: 'work', path: '.env' })).toMatchObject({ ok: false, code: 'denied' });
});

it('observes raw cells from the requested page and returns redacted display cells', async () => {
  const cells: { value: string; row: number | null; column: number }[] = [];
  const reader = createFileReader({ roots: {} }, { limits: { maxRows: 1 }, onRawCsvCell: cell => { cells.push(cell); } });
  const attachments = attachment(Buffer.from('Contact,Note\nfirst@example.com,one\nnext@example.com,two'), 'data.csv');
  expect(await reader.read({ attachmentId: 'visible', cursor: '1' }, { attachments })).toMatchObject({
    ok: true, content: { kind: 'csv', header: ['Contact', 'Note'], rows: [['[REDACTED:email]', 'two']] },
  });
  expect(cells).toEqual([
    { value: 'Contact', row: null, column: 0 },
    { value: 'Note', row: null, column: 1 },
    { value: 'next@example.com', row: 1, column: 0 },
    { value: 'two', row: 1, column: 1 },
  ]);
});
