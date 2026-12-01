import { expect, test, vi } from "vitest";
import { droppedUri, handleImageDrop, hexOrDefault, overridesThemePageFromSelectValue, overridesThemePageSelectValue, readFileAsDataUrl, showsCoverImageSlot, showsHideCoverInBodyToggle, titleNodeText, toolbarBtnClass, withTitleNode } from "../post-editor-input.rules.js";

test('prepends a title to an existing untitled body without dropping or mutating its blocks', () => {
  const content = [{ type: 'paragraph', content: [{ type: 'text', text: 'Opening' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Closing' }] }];
  const bodyJson = { type: 'doc', content };
  expect(withTitleNode({ bodyJson, title: 'Stored title' })).toEqual({ type: 'doc', content: [
    { type: 'title', content: [{ type: 'text', text: 'Stored title' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Opening' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Closing' }] },
  ] });
  expect(bodyJson).toEqual({ type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Opening' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Closing' }] },
  ] });
});

test("file read errors reject with the reader error", async () => {
  const error = new Error("read failure");
  const reader = { result: null, error, onerror: null as ((event: ProgressEvent<FileReader>) => void) | null, onload: null as ((event: ProgressEvent<FileReader>) => void) | null, readAsDataURL: vi.fn() };
  const pending = readFileAsDataUrl({ file: { name: "image.png" } as File, deps: { createReader: () => reader } });
  expect(reader.readAsDataURL).toHaveBeenCalledOnce();
  reader.onerror!({} as ProgressEvent<FileReader>);
  await expect(pending).rejects.toBe(error);
});

test("external URL drop inserts once while internal reordering stays unhandled", () => {
  const insertImageAtDrop = vi.fn(() => true);
  const preventDefault = vi.fn();
  const event = { dataTransfer: { getData: (kind: string) => kind === "text/uri-list" ? " https://example.test/image.png " : "" }, preventDefault, clientX: 1, clientY: 2 } as unknown as DragEvent;
  const view = {};
  expect(handleImageDrop({ view, event, moved: false, deps: { insertImageAtDrop } })).toBe(true);
  expect(insertImageAtDrop).toHaveBeenCalledExactlyOnceWith({ view, event, src: "https://example.test/image.png" });
  expect(preventDefault).toHaveBeenCalledOnce();
  insertImageAtDrop.mockClear();
  preventDefault.mockClear();
  expect(handleImageDrop({ view, event, moved: true, deps: { insertImageAtDrop } })).toBe(false);
  expect(insertImageAtDrop).not.toHaveBeenCalled();
  expect(preventDefault).not.toHaveBeenCalled();
});

test("title replacement retains title attributes and the rest of the authored document", () => {
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "body" }] };
  const bodyJson = { type: "doc", attrs: { custom: true }, content: [{ type: "title", attrs: { textAlign: "center" }, content: [{ type: "text", text: "old" }] }, paragraph] };
  expect(withTitleNode({ bodyJson, title: "new" })).toEqual({ ...bodyJson, content: [{ ...bodyJson.content[0], content: [{ type: "text", text: "new" }] }, paragraph] });
  expect(bodyJson.content[0]?.content?.[0]?.text).toBe("old");
});

test("theme-collision choices retain the distinction between default, post and theme", () => {
  expect(["default", "post", "theme"].map(value => overridesThemePageFromSelectValue({ value }))).toEqual([null, true, false]);
  expect([null, true, false].map(overridesThemePage => overridesThemePageSelectValue({ overridesThemePage }))).toEqual(["default", "post", "theme"]);
});

test("toolbar controls signal active formatting and only display six-digit hex colors", () => {
  expect(toolbarBtnClass({ active: true })).toBe("tb-btn on");
  expect(toolbarBtnClass({ active: false })).toBe("tb-btn");
  const fallback = "#171717";
  expect([null, "#f00", "red", "#12345g", "x#123456", "#123456ff", "#a1B2c3"].map(value => hexOrDefault({ value, fallback })))
    .toEqual([fallback, fallback, fallback, fallback, fallback, fallback, "#a1B2c3"]);
});

test("an external non-HTTP drop is left to the editor’s default handler", () => {
  const insertImageAtDrop = vi.fn();
  const preventDefault = vi.fn();
  const event = { dataTransfer: { getData: (format: string) => format === "text/plain" ? "/relative.png" : "" }, preventDefault } as unknown as DragEvent;
  expect(handleImageDrop({ view: {}, event, moved: false, deps: { insertImageAtDrop } })).toBe(false);
  expect(preventDefault).not.toHaveBeenCalled();
  expect(insertImageAtDrop).not.toHaveBeenCalled();
});

test("only document bodies get a cover slot and only posts get the in-body toggle", () => {
  expect(showsCoverImageSlot({ bodyFormat: "doc" })).toBe(true);
  expect(showsCoverImageSlot({ bodyFormat: undefined })).toBe(true);
  expect(showsCoverImageSlot({ bodyFormat: "html" })).toBe(false);
  expect(showsHideCoverInBodyToggle({ kind: "page" })).toBe(false);
  expect(showsHideCoverInBodyToggle({ kind: "post" })).toBe(true);
});

test.each([null, 'data:image/png;base64,YQ=='])('resolves a successful file read with result %j', async result => {
  const reader = { result, error: null, onerror: null as ((event: ProgressEvent<FileReader>) => void) | null,
    onload: null as ((event: ProgressEvent<FileReader>) => void) | null, readAsDataURL: vi.fn() };
  const file = { name: 'cover.png' } as File;
  const pending = readFileAsDataUrl({ file, deps: { createReader: () => reader } });
  expect(reader.readAsDataURL).toHaveBeenCalledExactlyOnceWith(file);
  reader.onload!({} as ProgressEvent<FileReader>);
  await expect(pending).resolves.toBe(result ?? '');
});

test('supplies an actionable read error when the reader omits its own error', async () => {
  const reader = { result: null, error: null, onerror: null as ((event: ProgressEvent<FileReader>) => void) | null,
    onload: null as ((event: ProgressEvent<FileReader>) => void) | null, readAsDataURL: vi.fn() };
  const pending = readFileAsDataUrl({ file: { name: 'cover.png' } as File, deps: { createReader: () => reader } });
  reader.onerror!({} as ProgressEvent<FileReader>);
  await expect(pending).rejects.toThrow('failed to read file');
});

test('prefers the URI-list format and handles a drop without data transfer', () => {
  const dataTransfer = { getData: (format: string) => format === 'text/uri-list' ? ' https://cdn.example/real.png ' : 'https://other.example/plain.png' } as DataTransfer;
  expect(droppedUri({ dataTransfer })).toBe('https://cdn.example/real.png');
  expect(droppedUri({ dataTransfer: null })).toBe('');
  const insertImageAtDrop = vi.fn(() => true);
  const preventDefault = vi.fn();
  const event = { dataTransfer: null, preventDefault } as unknown as DragEvent;
  expect(handleImageDrop({ view: {}, event, moved: false, deps: { insertImageAtDrop } })).toBe(false);
  expect(insertImageAtDrop).not.toHaveBeenCalled();
  expect(preventDefault).not.toHaveBeenCalled();
});

test.each([null, [], 7, { content: null }, { content: [null] }, { content: [{ type: 'paragraph' }] },
  { content: [{ type: 'title', content: null }] }].map(bodyJson => ({ bodyJson })))('reads an absent or malformed title as empty (%j)', ({ bodyJson }) => {
  expect(titleNodeText({ bodyJson })).toBe('');
});

test('concatenates only text children of the title and preserves an already migrated document', () => {
  const bodyJson = { type: 'doc', content: [{ type: 'title', attrs: { align: 'center' }, content: [
    { type: 'text', text: 'Hello ' }, null, 'invalid', { type: 'hardBreak' }, { text: 7 }, { type: 'text', text: 'world' },
  ] }, { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] };
  expect(titleNodeText({ bodyJson })).toBe('Hello world');
  expect(withTitleNode({ bodyJson, title: 'Hello world' })).toBe(bodyJson);
});

test.each([null, [], { type: 'doc', content: 'malformed' }].map(bodyJson => ({ bodyJson })))('creates an empty title and a required block for an empty document (%j)', ({ bodyJson }) => {
  expect(withTitleNode({ bodyJson, title: '' })).toEqual({ type: 'doc', content: [{ type: 'title', content: [] }, { type: 'paragraph' }] });
});
