// @vitest-environment jsdom
/** Tests the shared file-transfer primitives used by browser drop targets and file dropzone. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  filesFromClipboardData,
  filesFromDataTransfer,
  filesFromFileSystemEntry,
  normalizePastedFile,
  shouldIgnoreClipboardFilePaste,
} from '../file-transfer.js';
import { extensionForMimeType } from '@jini-ai/core/text';

afterEach(() => { vi.useRealTimers(); });

describe('normalizePastedFile', () => {
  it('names an unnamed paste pasted-<UTC second stamp><ext>, keeping its bytes, type and lastModified', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-04T13:05:09.876Z') });
    const original = new File(['abc'], '', { type: 'image/avif', lastModified: 1_234_567 });
    const renamed = normalizePastedFile(original);
    expect(renamed.name).toBe('pasted-2026-10-04T13-05-09.avif');
    expect(renamed.type).toBe('image/avif');
    expect(renamed.lastModified).toBe(1_234_567);
    vi.useRealTimers(); // jsdom's FileReader schedules its load on a timer
    expect(await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(renamed); })).toBe('abc');
  });

  it('treats a whitespace-only name as unnamed and leaves no extension for an unknown type', () => {
    vi.useFakeTimers({ now: new Date('2026-01-02T03:04:05.000Z') });
    expect(normalizePastedFile(new File(['x'], '   ', { type: 'application/x-unknown' })).name).toBe('pasted-2026-01-02T03-04-05');
  });

  it('applies the rename to clipboard files from both the files list and the items list', () => {
    vi.useFakeTimers({ now: new Date('2026-01-02T03:04:05.000Z') });
    const unnamed = new File(['x'], '', { type: 'image/png' });
    const viaFiles = filesFromClipboardData({ clipboardData: { files: [unnamed], items: [] } as unknown as DataTransfer });
    expect(viaFiles.map((f) => f.name)).toEqual(['pasted-2026-01-02T03-04-05.png']);
    const viaItems = filesFromClipboardData({ clipboardData: { files: [], items: [
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => null },
      { kind: 'file', getAsFile: () => unnamed },
    ] } as unknown as DataTransfer });
    expect(viaItems.map((f) => f.name)).toEqual(['pasted-2026-01-02T03-04-05.png']);
    expect(filesFromClipboardData({ clipboardData: null })).toEqual([]);
  });
});

describe('filesFromClipboardData', () => {
  it('null clipboardData yields no files', () => {
    expect(filesFromClipboardData({ clipboardData: null })).toEqual([]);
  });

  it('prefers clipboardData.files when present', () => {
    const f = new File(['x'], 'x.png');
    const files = filesFromClipboardData({ clipboardData: { files: [f], items: [] } as unknown as DataTransfer });
    expect(files).toEqual([f]);
  });

  it('falls back to file-kind items via getAsFile, skipping non-file items and null getAsFile results', () => {
    const f = new File(['x'], 'x.png');
    const items = [
      { kind: 'file', getAsFile: () => f },
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => null },
    ];
    const files = filesFromClipboardData({ clipboardData: { files: [], items } as unknown as DataTransfer });
    expect(files).toEqual([f]);
  });
});

describe('normalizePastedFile', () => {
  it('passes through a file that already has a name', () => {
    const f = new File(['x'], 'x.png');
    expect(normalizePastedFile(f)).toBe(f);
  });

  it('synthesizes a timestamped name for an unnamed file', () => {
    const f = new File(['x'], '', { type: 'image/png' });
    const result = normalizePastedFile(f);
    expect(result.name).toMatch(/^pasted-.*\.png$/);
  });
});

describe('extensionForMimeType', () => {
  it.each([
    ['image/png', '.png'],
    ['image/jpeg', '.jpg'],
    ['image/gif', '.gif'],
    ['image/webp', '.webp'],
    ['image/svg+xml', '.svg'],
    ['text/html', '.html'],
    ['text/plain', '.txt'],
    ['application/octet-stream', ''],
  ])('%s -> %s', (mime, ext) => {
    expect(extensionForMimeType({ mimeType: mime })).toBe(ext);
  });
});

describe('shouldIgnoreClipboardFilePaste', () => {
  it('false for a non-HTMLElement target', () => {
    expect(shouldIgnoreClipboardFilePaste({ target: null })).toBe(false);
  });

  it('true for a contenteditable ancestor', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    const span = document.createElement('span');
    div.appendChild(span);
    expect(shouldIgnoreClipboardFilePaste({ target: span })).toBe(true);
  });

  it.each(['input', 'textarea', 'select'])('true for a %s target', (tag) => {
    expect(shouldIgnoreClipboardFilePaste({ target: document.createElement(tag) })).toBe(true);
  });

  it('false for a generic element', () => {
    expect(shouldIgnoreClipboardFilePaste({ target: document.createElement('div') })).toBe(false);
  });
});

describe('filesFromDataTransfer', () => {
  it('falls back to dataTransfer.files when there are no items', async () => {
    const f = new File(['x'], 'x.txt');
    const result = await filesFromDataTransfer({ items: [], files: [f] } as unknown as DataTransfer);
    expect(result).toEqual([f]);
  });

  it('treats a missing (undefined) items list the same as an empty one', async () => {
    const f = new File(['x'], 'x.txt');
    const result = await filesFromDataTransfer({ items: undefined, files: [f] } as unknown as DataTransfer);
    expect(result).toEqual([f]);
  });

  it('treats a missing (undefined) files list the same as an empty one', async () => {
    const item = { kind: 'file', getAsFile: () => new File(['x'], 'x.txt') } as unknown as DataTransferItem;
    const result = await filesFromDataTransfer({ items: [item], files: undefined } as unknown as DataTransfer);
    expect(result).toHaveLength(1);
  });

  it('reads a file-kind item with no entry API via getAsFile', async () => {
    const f = new File(['x'], 'x.txt');
    const item = { kind: 'file', getAsFile: () => f } as unknown as DataTransferItem;
    const result = await filesFromDataTransfer({ items: [item], files: [] } as unknown as DataTransfer);
    expect(result).toEqual([f]);
  });

  it('drops a non-file item with no entry API and no fallback', async () => {
    const item = { kind: 'string', getAsFile: () => null } as unknown as DataTransferItem;
    const result = await filesFromDataTransfer({ items: [item], files: [] } as unknown as DataTransfer);
    expect(result).toEqual([]);
  });

  it('recursively expands a dropped folder entry, tagging the nested file with its relative path', async () => {
    const nestedFile = new File(['x'], 'nested.txt');
    const fileEntry = {
      isFile: true,
      isDirectory: false,
      fullPath: '/my-folder/nested.txt',
      file: (success: (f: File) => void) => success(nestedFile),
    } as unknown as FileSystemEntry;
    let readCalls = 0;
    const dirEntry = {
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (success: (entries: FileSystemEntry[]) => void) => {
          readCalls += 1;
          success(readCalls === 1 ? [fileEntry] : []);
        },
      }),
    } as unknown as FileSystemEntry;
    const item = {
      kind: 'file',
      webkitGetAsEntry: () => dirEntry,
    } as unknown as DataTransferItem;
    const result = await filesFromDataTransfer({ items: [item], files: [] } as unknown as DataTransfer);
    expect(result).toEqual([nestedFile]);
    expect((result[0] as { relativePath?: string }).relativePath).toBe('my-folder/nested.txt');
  });

  it('preserves a two-level folder structure across sibling files and a nested subdirectory', async () => {
    const rootFile = new File(['x'], 'readme.txt');
    const rootFileEntry = {
      isFile: true,
      isDirectory: false,
      fullPath: '/project/readme.txt',
      file: (success: (f: File) => void) => success(rootFile),
    } as unknown as FileSystemEntry;
    const nestedFile = new File(['x'], 'a.txt');
    const nestedFileEntry = {
      isFile: true,
      isDirectory: false,
      fullPath: '/project/sub/a.txt',
      file: (success: (f: File) => void) => success(nestedFile),
    } as unknown as FileSystemEntry;
    let subReadCalls = 0;
    const subDirEntry = {
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (success: (entries: FileSystemEntry[]) => void) => {
          subReadCalls += 1;
          success(subReadCalls === 1 ? [nestedFileEntry] : []);
        },
      }),
    } as unknown as FileSystemEntry;
    let rootReadCalls = 0;
    const rootDirEntry = {
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (success: (entries: FileSystemEntry[]) => void) => {
          rootReadCalls += 1;
          success(rootReadCalls === 1 ? [rootFileEntry, subDirEntry] : []);
        },
      }),
    } as unknown as FileSystemEntry;
    const item = { kind: 'file', webkitGetAsEntry: () => rootDirEntry } as unknown as DataTransferItem;

    const result = await filesFromDataTransfer({ items: [item], files: [] } as unknown as DataTransfer);

    const byName = new Map(result.map((f) => [f.name, (f as { relativePath?: string }).relativePath]));
    expect(byName.get('readme.txt')).toBe('project/readme.txt');
    expect(byName.get('a.txt')).toBe('project/sub/a.txt');
  });

  it('falls back to dataTransfer.files when every item entry read rejects', async () => {
    const fallback = new File(['x'], 'fallback.txt');
    const failingEntry = {
      isFile: true,
      isDirectory: false,
      file: (_success: (f: File) => void, error: (e: DOMException) => void) => error(new DOMException('nope')),
    } as unknown as FileSystemEntry;
    const item = { kind: 'file', webkitGetAsEntry: () => failingEntry } as unknown as DataTransferItem;
    const result = await filesFromDataTransfer({ items: [item], files: [fallback] } as unknown as DataTransfer);
    expect(result).toEqual([fallback]);
  });

  it('throws when every item entry read rejects and there is no fallback', async () => {
    const failingEntry = {
      isFile: true,
      isDirectory: false,
      file: (_success: (f: File) => void, error: (e: DOMException) => void) => error(new DOMException('nope')),
    } as unknown as FileSystemEntry;
    const item = { kind: 'file', webkitGetAsEntry: () => failingEntry } as unknown as DataTransferItem;
    await expect(filesFromDataTransfer({ items: [item], files: [] } as unknown as DataTransfer)).rejects.toThrow('nope');
  });
});

describe('filesFromFileSystemEntry', () => {
  it('resolves a file entry, tagged with its relative path derived from fullPath', async () => {
    const f = new File(['x'], 'x.txt');
    const entry = {
      isFile: true,
      isDirectory: false,
      fullPath: '/x.txt',
      file: (success: (f: File) => void) => success(f),
    } as unknown as FileSystemEntry;
    const result = await filesFromFileSystemEntry(entry);
    expect(result).toEqual([f]);
    expect((result[0] as { relativePath?: string }).relativePath).toBe('x.txt');
  });

  it('returns empty for a directory entry with no createReader', async () => {
    const entry = { isFile: false, isDirectory: true } as unknown as FileSystemEntry;
    await expect(filesFromFileSystemEntry(entry)).resolves.toEqual([]);
  });

  it('returns empty for an entry that is neither a file nor a directory', async () => {
    const entry = { isFile: false, isDirectory: false } as unknown as FileSystemEntry;
    await expect(filesFromFileSystemEntry(entry)).resolves.toEqual([]);
  });

  it('rejects when a folder read fails', async () => {
    const entry = {
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (_success: (e: FileSystemEntry[]) => void, error: (e: DOMException) => void) =>
          error(new DOMException('boom')),
      }),
    } as unknown as FileSystemEntry;
    await expect(filesFromFileSystemEntry(entry)).rejects.toThrow(/Could not read dropped folder/);
  });
});
