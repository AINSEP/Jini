import { expect, it, vi } from 'vitest';
import { createSavedExporter, officeExportAction, editorExportInput } from '../src/export.js';
import type { ArtifactRef } from '../src/export.js';
import type { DocRef } from '../src/docs.js';
import type { SourceRef } from '../src/storage.js';
import { createMemoryOffice } from '../src/testing.js';

const id = '00123456-1234-4567-9234-123456789abc';
const source = id as SourceRef;
const ref = 'export' as ArtifactRef;
const target = { ref: id as DocRef };
const request = editorExportInput.parse({ id, revision: 1, format: 'pdf' });
const file = { name: 'Quarterly report.pdf', mimeType: 'application/pdf', bytes: Uint8Array.of(1, 2) };

async function fixture() {
  const office = createMemoryOffice();
  await office.sources.transact(tx => tx.create(source, 'report'));
  const render = vi.fn(async () => file);
  const exporter = createSavedExporter({
    resolve: async () => {
      const version = (await office.sources.read(source))!;
      return { piece: 'docs', target, ref: source, expectedRevision: version.revision, trashed: version.trashed };
    },
    docs: { export: render },
    artifacts: office.artifacts,
  });
  return { office, exporter, render };
}

it('preserves the byte and Library tool replies and dispatches the saved revision', async () => {
  const { exporter, render, office } = await fixture();
  const action = officeExportAction(exporter, async (_, chatId) => {
    expect(chatId).toBe('chat');
    return { ref, expectedRevision: null };
  }, artifact => ({ libraryId: artifact.ref, name: artifact.name, path: '/export', reference: 'export' }));
  await expect(action.apply(request, { actor: 'user' })).resolves.toEqual({ name: file.name, mime: file.mimeType, bytes: file.bytes });
  expect(await office.artifacts.get(ref)).toBeUndefined();
  await expect(action.apply(request, { actor: 'agent', chatScope: { libraryChatId: 'chat' } }))
    .resolves.toEqual({ libraryId: ref, name: file.name, path: '/export', reference: 'export', pendingSuggestions: 0 });
  expect(render).toHaveBeenCalledWith({ ...target, expectedRevision: 1, format: 'pdf' });
  expect(await office.artifacts.read(ref)).toEqual(file.bytes);
});

it('rejects a source write after rendering and leaves no artifact', async () => {
  const { exporter, office, render } = await fixture();
  render.mockImplementationOnce(async () => {
    await office.sources.transact(tx => tx.compareAndSwap(source, 1, 'changed'));
    return file;
  });
  await expect(exporter.publish(request, { ref, expectedRevision: null })).rejects.toMatchObject({ code: 'stale-revision' });
  expect(await office.artifacts.get(ref)).toBeUndefined();
});

it('rejects a cancelled render and a mislabeled codec result', async () => {
  const { exporter, office, render } = await fixture();
  const controller = new AbortController();
  render.mockImplementationOnce(async () => { controller.abort(); return file; });
  await expect(exporter.publish({ ...request, signal: controller.signal }, { ref, expectedRevision: null }))
    .rejects.toMatchObject({ code: 'cancelled' });
  render.mockResolvedValueOnce({ ...file, mimeType: 'image/png' });
  await expect(exporter.publish(request, { ref, expectedRevision: null })).rejects.toMatchObject({ code: 'bad-format' });
  expect(await office.artifacts.get(ref)).toBeUndefined();
});

it('allows only one concurrent create at the same destination', async () => {
  const { exporter, office } = await fixture();
  const results = await Promise.allSettled([
    exporter.publish(request, { ref, expectedRevision: null }),
    exporter.publish(request, { ref, expectedRevision: null }),
  ]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(result => result.status === 'rejected')).toEqual([
    { status: 'rejected', reason: expect.objectContaining({ code: 'stale-revision' }) },
  ]);
  expect(await office.artifacts.get(ref)).toMatchObject({ revision: 1 });
});

it.each(['user', 'agent'] as const)('keeps CSV cell warnings in the %s export reply', async actor => {
  const office = createMemoryOffice();
  await office.sources.transact(tx => tx.create(source, 'report'));
  const warnings = ['Missing formula result in Totals!B1'];
  const exporter = createSavedExporter({
    resolve: async () => ({ piece: 'spreadsheets', target: { ref: id as import('../src/spreadsheets/repository.js').WorkbookRef },
      ref: source, expectedRevision: 1, trashed: false }),
    spreadsheets: { export: async () => ({ ...file, name: 'Totals.csv', mimeType: 'text/csv', warnings }) },
    artifacts: office.artifacts,
  });
  const action = officeExportAction(exporter, async () => ({ ref, expectedRevision: null }),
    artifact => ({ libraryId: artifact.ref, name: artifact.name, path: 'export', reference: 'export' }));
  await expect(action.apply({ ...request, format: 'csv' }, { actor, chatScope: { libraryChatId: 'chat' } }))
    .resolves.toMatchObject({ warnings });
});
