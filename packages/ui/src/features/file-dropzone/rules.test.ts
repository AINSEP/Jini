// @vitest-environment jsdom
import { expect, it } from 'vitest';
import * as rules from './rules.js';
import * as constants from './constants.js';

it.each([
  ['a.PNG', 'image/jpeg', 'image'], ['a.png', 'video/mp4', 'video'], ['a.png', 'audio/ogg', 'audio'],
  ['a.png', 'application/pdf', 'pdf'], ['a.txt', 'text/html', 'html'], ['a.txt', 'font/woff2', 'font'],
  ['a.png', 'text/plain', 'text'], ['a.WOFF', 'application/octet-stream', 'font'], ['a.pptx', '', 'slides'], ['unknown.bin', '', 'other'],
])('classifies %s with MIME %s as %s', (name, type, expected) => {
  expect(rules.fileDropzoneKind(new File([], name, { type }))).toBe(expected);
});

it('pins extension catalog and checks every fallback classification', () => {
  const groups = {
    image: 'png jpg jpeg gif webp svg avif bmp ico apng', font: 'woff woff2 ttf otf eot', pdf: 'pdf', html: 'html htm',
    video: 'mp4 webm mov m4v ogv', audio: 'mp3 wav ogg m4a aac flac', slides: 'ppt pptx key odp',
    text: 'txt md markdown json csv css js jsx ts tsx xml yml yaml toml',
  } as const;
  const expected = Object.fromEntries(Object.entries(groups).flatMap(([kind, extensions]) => extensions.split(' ').map(extension => [extension, kind])));
  expect(constants.FILE_DROPZONE_KIND_BY_EXTENSION).toEqual(expected);
  for (const [extension, kind] of Object.entries(expected)) {
    expect(rules.fileDropzoneKind(new File([], `asset.${extension.toUpperCase()}`, { type: 'application/octet-stream' }))).toBe(kind);
  }
});

it('extracts only a trailing alphanumeric extension and truncates badge labels', () => {
  for (const [name, extension, label] of [['a/b.JPEG', 'jpeg', 'JPEG'], ['README', '', 'FILE'], ['a.markdown', 'markdown', 'MARK'], ['a.png!', '', 'FILE'], ['a.png\njunk', '', 'FILE'], ['a.', '', 'FILE']]) {
    const file = new File([], name!);
    expect(rules.fileDropzoneExtension(file)).toBe(extension);
    expect(rules.fileDropzoneExtensionLabel(file)).toBe(label);
  }
});

it('requests object URLs only for renderable media and fonts', () => {
  const kinds = ['image', 'video', 'audio', 'pdf', 'html', 'font', 'text', 'slides', 'other'] as const;
  expect(kinds.map(kind => rules.fileDropzoneNeedsObjectUrl({ kind }))).toEqual([true, true, true, true, true, true, false, false, false]);
});

it.each([[0, ''], [-1, ''], [1, '1 B'], [1023, '1023 B'], [1024, '1 KB'], [1536, '2 KB'], [1048575, '1024 KB'], [1048576, '1.0 MB'], [1572864, '1.5 MB']] as const)('formats %s bytes as %s', (bytes, expected) => {
  expect(rules.fileDropzoneSizeLabel({ bytes })).toBe(expected);
});

it('keys staged files by name, size and mtime and generates CSS-safe font families', () => {
  const file = new File(['abc'], ' --My Font!.woff-- ', { lastModified: 123 });
  expect(rules.fileDropzoneStagingKey(file)).toBe(' --My Font!.woff-- :3:123');
  expect(rules.fileDropzoneFontFamilyName({ file, index: 2 })).toBe('jini-file-dropzone-font-2-My-Font-woff');
  expect(rules.fileDropzoneFontFamilyName({ file: new File([], '!!!'), index: 3 })).toBe('jini-file-dropzone-font-3-font');
  expect(rules.fileDropzoneFontFamilyName({ file: new File([], 'abcdefghijklmnopqrstuvwxyz.ttf'), index: 4 })).toBe('jini-file-dropzone-font-4-abcdefghijklmnopqrstuvwx');
});

it('shows processing at either threshold, including accumulated bytes', () => {
  const file = new File(['abcd'], 'a');
  const decide = ({ files, totalBytesThreshold = 8 }: { files: File[]; totalBytesThreshold?: number }) => rules.fileDropzoneShouldShowProcessing({ files, fileCountThreshold: 3, totalBytesThreshold });
  expect(decide({ files: [] })).toBe(false);
  expect(decide({ files: [file] })).toBe(false);
  expect(decide({ files: [file, file] })).toBe(true);
  expect(decide({ files: [file, file], totalBytesThreshold: 9 })).toBe(false);
  expect(decide({ files: [file, file], totalBytesThreshold: 7 })).toBe(true);
  expect(decide({ files: [file, file, file], totalBytesThreshold: 100 })).toBe(true);
  expect(decide({ files: [file, file, file, file], totalBytesThreshold: 100 })).toBe(true);
});

it('pins preview, glyph and loading-affordance defaults', () => {
  expect(constants.FILE_DROPZONE_GLYPH_ICON).toEqual({ image: 'image', font: 'file', pdf: 'file', html: 'file-code', video: 'play', audio: 'volume', slides: 'present', text: 'file-code', other: 'file' });
  expect([constants.FILE_DROPZONE_FONT_SPECIMEN, constants.FILE_DROPZONE_FONT_PANGRAM]).toEqual(['Ag', 'The quick brown fox jumps over the lazy dog 0123456789']);
  expect([constants.FILE_DROPZONE_TEXT_PREVIEW_BYTES, constants.FILE_DROPZONE_TEXT_THUMB_CHARS, constants.FILE_DIALOG_FOCUS_DELAY_MS, constants.FILE_DIALOG_WARMUP_MS, constants.FILE_DIALOG_STALE_MS, constants.FILE_DROPZONE_PROCESSING_MIN_VISIBLE_MS, constants.FILE_DROPZONE_PROCESSING_FILE_COUNT_THRESHOLD, constants.FILE_DROPZONE_PROCESSING_BYTES_THRESHOLD]).toEqual([16384, 360, 120, 450, 30000, 900, 24, 4194304]);
});
