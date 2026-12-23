import { expect, it, vi } from 'vitest';
import { createDocCommands, OfficeError, patchDocument } from '../src/docs.js';
import type { DocCommandHost, DocPort, DocRef, DocSnapshot } from '../src/docs.js';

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
    docs: { open: async () => stored, save: write, export: write } as unknown as DocPort,
    resolve: () => target, live: () => live, ownsDraft: () => false, publish: write,
  });
  const signal = new AbortController().signal;
  await expect(commands.save({}, signal)).rejects.toThrow('unsaved changes');
  await expect(commands.export({ format: 'docx' }, signal)).rejects.toThrow('unsaved changes');
  expect(write).not.toHaveBeenCalled();
  expect(live).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'save' }), signal);
});
