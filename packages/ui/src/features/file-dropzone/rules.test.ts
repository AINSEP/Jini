// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import * as rules from './rules.js';
import * as constants from './constants.js';
import {
  fileDropzoneExtension,
  fileDropzoneExtensionLabel,
  fileDropzoneFontFamilyName,
  fileDropzoneKind,
  fileDropzoneNeedsObjectUrl,
  fileDropzoneShouldShowProcessing,
  fileDropzoneSizeLabel,
  fileDropzoneStagingKey,
} from './rules.js';

function file(name: string, type = '', size = 0): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe('fileDropzoneExtension', () => {
  it('lowercases a mixed-case extension', () => {
    expect(fileDropzoneExtension(file('Photo.PNG'))).toBe('png');
  });

  it('returns empty string for an extensionless name', () => {
    expect(fileDropzoneExtension(file('README'))).toBe('');
  });
});

describe('fileDropzoneKind', () => {
  it('trusts an image/* MIME type over extension', () => {
    expect(fileDropzoneKind(file('weird.bin', 'image/png'))).toBe('image');
  });

  it('trusts video/* and audio/* MIME types', () => {
    expect(fileDropzoneKind(file('a', 'video/mp4'))).toBe('video');
    expect(fileDropzoneKind(file('a', 'audio/mpeg'))).toBe('audio');
  });

  it('recognizes application/pdf and text/html MIME types', () => {
    expect(fileDropzoneKind(file('a', 'application/pdf'))).toBe('pdf');
    expect(fileDropzoneKind(file('a', 'text/html'))).toBe('html');
  });

  it('recognizes a generic font/* MIME type', () => {
    expect(fileDropzoneKind(file('a', 'font/woff2'))).toBe('font');
  });

  it('recognizes a generic text/* MIME type', () => {
    expect(fileDropzoneKind(file('a', 'text/csv'))).toBe('text');
  });

  it('falls back to extension when MIME type is empty (e.g. application/octet-stream)', () => {
    expect(fileDropzoneKind(file('brand.woff2', ''))).toBe('font');
    expect(fileDropzoneKind(file('deck.pptx', ''))).toBe('slides');
  });

  it('falls back to "other" for an unrecognized extension and MIME', () => {
    expect(fileDropzoneKind(file('archive.zip', ''))).toBe('other');
  });
});

describe('fileDropzoneNeedsObjectUrl', () => {
  it('is true for image/video/audio/pdf/html/font', () => {
    for (const kind of ['image', 'video', 'audio', 'pdf', 'html', 'font'] as const) {
      expect(fileDropzoneNeedsObjectUrl({ kind })).toBe(true);
    }
  });

  it('is false for slides/text/other', () => {
    for (const kind of ['slides', 'text', 'other'] as const) {
      expect(fileDropzoneNeedsObjectUrl({ kind })).toBe(false);
    }
  });
});

describe('fileDropzoneExtensionLabel', () => {
  it('uppercases and caps at 4 chars', () => {
    expect(fileDropzoneExtensionLabel(file('a.jpeg'))).toBe('JPEG');
  });

  it('falls back to FILE for an extensionless name', () => {
    expect(fileDropzoneExtensionLabel(file('README'))).toBe('FILE');
  });
});

describe('fileDropzoneSizeLabel', () => {
  it('returns empty string for zero or negative bytes', () => {
    expect(fileDropzoneSizeLabel({ bytes: 0 })).toBe('');
    expect(fileDropzoneSizeLabel({ bytes: -5 })).toBe('');
  });

  it('formats sub-KB sizes in bytes', () => {
    expect(fileDropzoneSizeLabel({ bytes: 512 })).toBe('512 B');
  });

  it('formats sub-MB sizes in rounded KB', () => {
    expect(fileDropzoneSizeLabel({ bytes: 2048 })).toBe('2 KB');
  });

  it('formats MB-and-above sizes with one decimal', () => {
    expect(fileDropzoneSizeLabel({ bytes: 5 * 1024 * 1024 })).toBe('5.0 MB');
  });
});

describe('fileDropzoneStagingKey', () => {
  it('combines name, size, and lastModified', () => {
    const f = new File(['x'], 'a.txt', { lastModified: 123 });
    expect(fileDropzoneStagingKey(f)).toBe(`a.txt:${f.size}:123`);
  });
});

describe('fileDropzoneFontFamilyName', () => {
  it('slugifies the filename (collapsing runs of non-alphanumerics to one dash) and includes the index', () => {
    expect(fileDropzoneFontFamilyName({ file: file('My Font!.woff2'), index: 2 })).toBe('jini-file-dropzone-font-2-My-Font-woff2');
  });

  it('falls back to "font" for a name that slugifies to nothing', () => {
    expect(fileDropzoneFontFamilyName({ file: file('!!!'), index: 0 })).toBe('jini-file-dropzone-font-0-font');
  });

  it('caps the slug at 24 characters', () => {
    const long = file('abcdefghijklmnopqrstuvwxyz.woff2');
    const name = fileDropzoneFontFamilyName({ file: long, index: 0 });
    expect(name).toBe('jini-file-dropzone-font-0-abcdefghijklmnopqrstuvwx');
  });
});

describe('fileDropzoneShouldShowProcessing', () => {
  it('is true when the file count meets the threshold', () => {
    const files = Array.from({ length: 3 }, () => file('a', '', 10));
    expect(fileDropzoneShouldShowProcessing({ files, fileCountThreshold: 3, totalBytesThreshold: 1_000_000 })).toBe(true);
  });

  it('is false when below both thresholds', () => {
    const files = [file('a', '', 10), file('b', '', 10)];
    expect(fileDropzoneShouldShowProcessing({ files, fileCountThreshold: 3, totalBytesThreshold: 1_000_000 })).toBe(false);
  });

  it('is true when the total byte size meets the threshold even with few files', () => {
    const files = [file('a', '', 900), file('b', '', 200)];
    expect(fileDropzoneShouldShowProcessing({ files, fileCountThreshold: 10, totalBytesThreshold: 1000 })).toBe(true);
  });
});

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
