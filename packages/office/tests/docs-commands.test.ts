import { createToolRegistry, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createDocCommands, OfficeError, patchDocument, registerDocImageCommand } from '../src/docs.js';
import type { DocCommandHost, DocPort, DocRef, DocSnapshot, LiveDocRequest } from '../src/docs.js';

it.each([false, true])('saves and exports current text with suggestions enabled: %s', async (suggestAgentEdits) => {
  const pending = Number(suggestAgentEdits);
  const ref = 'document' as DocRef;
  const file = { name: 'Report.docx', mimeType: 'application/word', bytes: Uint8Array.of(1) };
  let current: DocSnapshot = {
    kind: 'Document', target: { ref }, html: '<p>Report</p>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: false,
  };
  const unexpected = () => { throw new Error('Unexpected document operation'); };
  const docs: DocPort = {
    create: unexpected, read: unexpected, undo: unexpected, importFile: unexpected, accept: unexpected,
    save: async ({ expectedRevision }) => {
      expect(expectedRevision).toBe(2);
      expect(current.html).toContain('Additional paragraph');
      return current;
    },
    open: async () => current,
    edit: async ({ expectedRevision, patch, suggestion }) => {
      if (expectedRevision !== current.revision) throw new OfficeError('stale-revision', 'The document changed.');
      expect(suggestion).toBe(suggestAgentEdits);
      current = { ...current, ...patchDocument(current, patch), revision: current.revision + 1, acceptedRevision: suggestAgentEdits ? 1 : 2, pending, canUndo: true };
      return current;
    },
    export: async ({ expectedRevision, format }) => {
      expect(expectedRevision).toBe(2);
      expect(format).toBe('docx');
      expect(current.html).toContain('Additional paragraph');
      return file;
    },
  };
  const published = { libraryId: 'file-id', name: file.name, reference: 'reference', path: '/file' };
  const host: DocCommandHost = {
    docs,
    resolve: () => ({ ref }),
    publish: async (files, precondition) => {
      expect(files).toEqual([file]);
      expect(precondition).toEqual({ target: { ref }, expectedRevision: 2 });
      return [published];
    },
  };
  const turn = createDocCommands(suggestAgentEdits ? { ...host, suggestAgentEdits } : host);
  const signal = new AbortController().signal;
  await expect(turn.edit('doc.insert', { revision: 1, markdown: 'Additional paragraph' }, signal))
    .resolves.toMatchObject({ id: ref, officeId: ref, revision: 2, pending, undoable: true });
  await expect(createDocCommands(host).save({ revision: 2 }, signal))
    .resolves.toMatchObject({ saved: true, revision: 2, pending });
  await expect(turn.read({}, signal)).resolves.toMatchObject({
    id: ref, officeId: ref, revision: 2, savedRevision: 2, pending,
    text: 'Report\n\nAdditional paragraph', sections: [], selection: undefined, truncated: false,
  });
  await expect(turn.export({ formats: ['docx', 'docx'] }, signal))
    .resolves.toEqual({ files: [published], revision: 2, pendingSuggestions: pending });
});

it('does not save or export typed text that is not the caller\'s to save', async () => {
  const target = { ref: 'document' as DocRef };
  const stored: DocSnapshot = { kind: 'Document', target, html: '<p>Report</p>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: false };
  const live = vi.fn(async () => ({ revision: 2, storedRevision: 1, dirty: true, html: '<p>Half a sentence</p>' }));
  const write = vi.fn();
  const commands = createDocCommands({
    docs: { open: async () => stored, save: write, export: write, undo: write } as unknown as DocPort,
    resolve: () => target, live: () => live, ownsDraft: () => false, publish: write,
  });
  const signal = new AbortController().signal;
  await expect(commands.save({}, signal)).rejects.toThrow('unsaved changes');
  await expect(commands.export({ format: 'docx' }, signal)).rejects.toThrow('unsaved changes');
  await expect(commands.undo({ revision: 2 }, signal)).rejects.toThrow('unsaved changes');
  expect(write).not.toHaveBeenCalled();
  expect(live).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'save' }), signal);
});

it.each([false, true])('uses the stored revision for undo with dirty editor: %s', async dirty => {
  const target = { ref: 'document' as DocRef };
  const stored: DocSnapshot = { kind: 'Document', target, html: '<p>Report</p>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: true };
  const draft = { ...stored, revision: 10, storedRevision: 1, dirty, html: '<p>Updated report</p>' };
  const live = vi.fn<LiveDocRequest>().mockResolvedValueOnce(draft)
    .mockResolvedValueOnce({ ...draft, storedRevision: 2, dirty: false });
  const undo = vi.fn<DocPort['undo']>().mockResolvedValue({ ...stored, revision: 3 });
  const commands = createDocCommands({
    docs: { open: async () => stored, undo } as unknown as DocPort,
    resolve: () => target, live: () => live, publish: vi.fn(),
  });
  const signal = new AbortController().signal;
  await expect(commands.undo({ revision: 10 }, signal)).resolves.toMatchObject({ revision: 3, undoable: true });
  expect(live.mock.calls).toEqual(dirty
    ? [[{ type: 'read', address: target }, signal], [{ type: 'save', address: target, storedRevision: 1, revision: 10 }, signal]]
    : [[{ type: 'read', address: target }, signal]]);
  expect(live.mock.invocationCallOrder.at(-1)).toBeLessThan(undo.mock.invocationCallOrder[0]!);
  expect(undo).toHaveBeenCalledExactlyOnceWith({ ...target, expectedRevision: dirty ? 2 : 1 });
});

it('refuses undo if the editor has a newer draft after saving', async () => {
  const target = { ref: 'document' as DocRef };
  const stored: DocSnapshot = { kind: 'Document', target, html: '<p>Report</p>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: true };
  const draft = { ...stored, revision: 10, storedRevision: 1, dirty: true };
  const live = vi.fn<LiveDocRequest>().mockResolvedValueOnce(draft)
    .mockResolvedValueOnce({ ...draft, revision: 11, storedRevision: 2 });
  const undo = vi.fn();
  const commands = createDocCommands({
    docs: { open: async () => stored, undo } as unknown as DocPort,
    resolve: () => target, live: () => live, publish: vi.fn(),
  });
  await expect(commands.undo({ revision: 10 })).rejects.toMatchObject({ code: 'stale-revision' });
  expect(undo).not.toHaveBeenCalled();
});

it('opens granted image bytes, inserts after a named section and records the normal undo', async () => {
  const target = { ref: 'document' as DocRef };
  const stored: DocSnapshot = { kind: 'Document', target, html: '<h1>Summary</h1><p>Before</p><h1>Next</h1>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: false };
  const undo = vi.fn(async () => stored);
  const edit = vi.fn<DocPort['edit']>(async ({ patch }) => ({ ...stored, ...patchDocument(stored, patch), revision: 2, canUndo: true }));
  const recordInverse = vi.fn<(undo: () => Promise<DocSnapshot>) => void>();
  const host = { docs: { open: async () => stored, edit, undo } as unknown as DocPort,
    resolve: () => target, publish: vi.fn(), recordInverse };
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const readImage = vi.fn(async () => png);
  const signal = new AbortController().signal;
  const input = { revision: 1, source: 'picture', alt: 'R&D', afterSection: 'Summary' };
  expect(createDocCommands(host).insertImage).toBeUndefined();
  const { insertImage } = createDocCommands({ ...host, readImage });
  await expect(insertImage!(input, signal)).resolves.toMatchObject({ revision: 2, undoable: true });
  expect(readImage).toHaveBeenCalledWith({ source: 'picture', target, signal });
  expect((await edit.mock.results[0]!.value).html).toContain('<p>Before</p><img alt="R&amp;D" src="data:image/png;base64,iVBORw0KGgo=" /><h1>Next</h1>');
  await recordInverse.mock.calls[0]![0]();
  expect(undo).toHaveBeenCalledWith({ ...target, expectedRevision: 2 });
  readImage.mockResolvedValueOnce(new TextEncoder().encode('<svg/>'));
  await expect(insertImage!(input, signal)).rejects.toMatchObject({ code: 'bad-format' });
  expect(edit).toHaveBeenCalledOnce();
});

function registeredImageCommand(html = '<p>Report</p>') {
  const target = { ref: 'document' as DocRef };
  const stored: DocSnapshot = { kind: 'Document', target, html, title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: false };
  const edit = vi.fn<DocPort['edit']>(async ({ patch }) => ({ ...stored, ...patchDocument(stored, patch), revision: 2 }));
  const readImage = vi.fn(async () => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  const register = vi.fn<(registration: ToolRegistration) => void>();
  registerDocImageCommand({
    host: { docs: { open: async () => stored, edit } as unknown as DocPort, resolve: () => target, publish: vi.fn(), readImage },
    registry: { ...createToolRegistry({}), register }, policy: { authorize: () => 'allow' },
  });
  const tool = register.mock.calls[0]![0];
  const signal = new AbortController().signal;
  const invoke = async (input: object) => tool.handler({ input, signal } as ToolExecutionContext);
  return { edit, invoke, readImage, signal, target, schema: tool.invocationSchema };
}

const image = '<img alt="" src="data:image/png;base64,iVBORw0KGgo=" />';
const imageUrl = 'https://example.test/a.png';

it('registers an HTTPS-only image command that defaults to the top and accepts a 2048-character URL', async () => {
  const { edit, invoke, readImage, signal, target, schema } = registeredImageCommand();
  expect(schema).toMatchObject({ required: ['source', 'revision'],
    properties: { source: { maxLength: 2048 }, placement: { default: 'top' } } });
  for (const source of ['picture', 'https:example.test/a.png', 'http://example.test/a.png']) {
    await expect(invoke({ source, revision: 1 })).rejects.toThrow();
  }
  const prefix = `${imageUrl.replace('https', 'HTTPS')}?signature=`;
  const source = prefix.padEnd(2048, 'x');
  await expect(invoke({ source: `${source}x`, revision: 1 })).rejects.toThrow();
  await expect(invoke({ source, revision: 1, afterSection: 1 })).rejects.toThrow();
  expect(readImage).not.toHaveBeenCalled();
  await expect(invoke({ source, revision: 1 })).resolves.toMatchObject({ revision: 2 });
  expect(readImage).toHaveBeenCalledExactlyOnceWith({ source, target, signal });
  expect((await edit.mock.results[0]!.value).html).toBe(`${image}<p>Report</p>`);
});

const summary = '<h1>Summary</h1><p>First</p>';
const details = '<h1>Details</h1><p>Last</p>';

it.each([
  [{ placement: 'top' }, `${image}${summary}${details}`],
  [{ placement: 'after_section', afterSection: 1 }, `${summary}${image}${details}`],
  [{ placement: 'append' }, `${summary}${details}${image}`],
])('places a registered image with %j', async (placement, expectedHtml) => {
  const { edit, invoke } = registeredImageCommand(summary + details);
  await expect(invoke({ source: imageUrl, revision: 1, ...placement })).resolves.toMatchObject({ revision: 2 });
  expect((await edit.mock.results[0]!.value).html).toBe(expectedHtml);
});

it('rejects missing or contradictory placement arguments before reading the image', async () => {
  const { invoke, readImage, edit } = registeredImageCommand();
  for (const placement of [
    { placement: 'after_section' }, { placement: 'after_section', afterSection: 0 },
    { placement: 'after_section', afterSection: 'Summary' }, { placement: 'append', afterSection: 1 },
  ]) {
    await expect(invoke({ source: imageUrl, revision: 1, ...placement })).rejects.toThrow();
  }
  expect(readImage).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
});
