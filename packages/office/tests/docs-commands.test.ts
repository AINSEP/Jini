import { expect, it } from 'vitest';
import { createDocCommands, OfficeError, patchDocument } from '../src/docs.js';
import type { DocCommandHost, DocPort, DocRef, DocSnapshot } from '../src/docs.js';

it('scopes pending suggestions to a turn and publishes with the saved revision', async () => {
  const ref = 'document' as DocRef;
  const file = { name: 'Report.docx', mimeType: 'application/word', bytes: Uint8Array.of(1) };
  let current: DocSnapshot = {
    kind: 'Document', target: { ref }, html: '<p>Report</p>', title: 'Report',
    revision: 1, acceptedRevision: 1, pending: 0, canUndo: false,
  };
  const unexpected = () => { throw new Error('Unexpected document operation'); };
  const docs: DocPort = {
    create: unexpected, read: unexpected, undo: unexpected, importFile: unexpected, save: unexpected,
    open: async () => current,
    edit: async ({ expectedRevision, patch, suggestion }) => {
      if (expectedRevision !== current.revision) throw new OfficeError('stale-revision', 'The document changed.');
      expect(suggestion).toBe(true);
      current = { ...current, ...patchDocument(current, patch), revision: current.revision + 1, pending: current.pending + 1, canUndo: true };
      return current;
    },
    accept: async ({ expectedRevision }) => {
      expect(expectedRevision).toBe(current.revision);
      current = { ...current, revision: current.revision + 1, acceptedRevision: current.revision + 1, pending: 0 };
      return current;
    },
    export: async ({ expectedRevision, format }) => {
      expect(expectedRevision).toBe(current.revision);
      expect(format).toBe('docx');
      return file;
    },
  };
  const published = { libraryId: 'file-id', name: file.name, reference: 'reference', path: '/file' };
  const host: DocCommandHost = {
    docs,
    resolve: () => ({ ref }),
    publish: async (files, precondition) => {
      expect(files).toEqual([file]);
      expect(precondition).toEqual({ target: { ref }, expectedRevision: current.revision });
      return [published];
    },
  };
  const turn = createDocCommands(host);
  const signal = new AbortController().signal;
  await expect(turn.edit('doc.insert', { revision: 1, markdown: 'Additional paragraph' }, signal))
    .resolves.toMatchObject({ id: ref, officeId: ref, revision: 2, pending: 1, undoable: true });
  await expect(createDocCommands(host).save({ revision: 2 }, signal)).resolves.toMatchObject({ saved: true, revision: 2, pending: 1 });
  await expect(turn.export({ format: 'docx' }, signal))
    .resolves.toEqual({ files: [published], revision: 2, pendingSuggestions: 0 });
  expect(current).toMatchObject({ revision: 2, acceptedRevision: 1, pending: 1 });
  await expect(turn.save({ revision: 2 }, signal)).resolves.toMatchObject({ saved: true, revision: 3, pending: 0 });
  await expect(turn.read({}, signal)).resolves.toEqual({
    id: ref, officeId: ref, revision: 3, savedRevision: 3, pending: 0,
    text: 'Report\n\nAdditional paragraph', sections: [], selection: undefined, truncated: false,
  });
  await expect(turn.export({ formats: ['docx', 'docx'] }, signal))
    .resolves.toEqual({ files: [published], revision: 3, pendingSuggestions: 0 });
});
