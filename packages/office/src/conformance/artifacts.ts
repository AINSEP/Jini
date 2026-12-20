import type { ArtifactLinkRef, ArtifactRef, OfficeArtifacts, OfficeFile } from '../export.js';
import type { RevisionedStore, SourceRef, SourceWritebackPort } from '../storage.js';
import type { OfficeConformanceRunner } from './runner.js';

export interface OfficeArtifactsConformanceFixture {
  readonly artifacts: OfficeArtifacts;
  readonly sources: RevisionedStore<string, SourceRef>;
  readonly sourceWriteback: SourceWritebackPort;
}

const target = 'export-one' as ArtifactRef;
const other = 'export-two' as ArtifactRef;
const source = 'note-one' as SourceRef;
const link = 'chat-message' as ArtifactLinkRef;

function file(value: number): OfficeFile {
  return { name: 'review.pdf', mimeType: 'application/pdf', bytes: Uint8Array.of(value) };
}

export function testOfficeArtifactsConformance(
  { describe, expect, it }: OfficeConformanceRunner,
  createOffice: () => OfficeArtifactsConformanceFixture | Promise<OfficeArtifactsConformanceFixture>,
): void {
  describe('artifact publication', () => {
    it('checks source and destination revisions and preserves the published artifact on conflict', async () => {
      const { artifacts, sources, sourceWriteback } = await createOffice();
      await sources.transact(tx => tx.create(source, 'draft'));
      const input = {
        ref: target, file: file(1), links: [link],
        ifMatch: { source: { ref: source, expectedRevision: 1 }, destination: null },
      };
      const saved = await artifacts.save(input);
      expect(saved).toEqual({
        ref: target, revision: 1, name: 'review.pdf', mimeType: 'application/pdf',
        source, links: [link], shared: false, trashed: false,
      });
      await expect(artifacts.save(input)).rejects.toMatchObject({
        code: 'stale-revision',
        message: 'Office record "export-one" expected revision (absent), found 1.',
      });

      const editorWrite = sourceWriteback.writeback({ ref: source, expectedRevision: 1, content: 'edited' });
      const staleExport = artifacts.save({ ...input, file: file(2), ifMatch: { ...input.ifMatch, destination: 1 } });
      await expect(staleExport).rejects.toMatchObject({
        code: 'stale-revision',
        message: 'Office record "note-one" expected revision 1, found 2.',
      });
      await expect(editorWrite).resolves.toMatchObject({ revision: 2, row: 'edited' });
      await expect(artifacts.get(target)).resolves.toEqual(saved);
      await expect(artifacts.read(target)).resolves.toEqual(Uint8Array.of(1));
    });

    it('publishes batch metadata, links and bytes together and snapshots input before waiting', async () => {
      const { artifacts } = await createOffice();
      const original = await artifacts.save({ ref: other, file: file(6), ifMatch: { destination: null } });
      const first = { ref: target, file: file(4), links: [link], ifMatch: { destination: null } };
      const failing = artifacts.saveBatch([first, { ref: other, file: file(7), ifMatch: { destination: null } }]);
      await expect(failing).rejects.toMatchObject({ code: 'stale-revision' });
      await expect(artifacts.get(target)).resolves.toBeUndefined();
      await expect(artifacts.read(target)).rejects.toMatchObject({ code: 'not-found' });
      await expect(artifacts.get(other)).resolves.toEqual(original);
      await expect(artifacts.read(other)).resolves.toEqual(Uint8Array.of(6));

      const retry = artifacts.saveBatch([first, { ref: other, file: file(7), ifMatch: { destination: 1 } }]);
      first.file.bytes[0] = 0;
      await expect(retry).resolves.toMatchObject([
        { ref: target, revision: 1, links: [link] },
        { ref: other, revision: 2 },
      ]);
      await expect(artifacts.read(target)).resolves.toEqual(Uint8Array.of(4));
      await expect(artifacts.read(other)).resolves.toEqual(Uint8Array.of(7));
    });

    it('applies revision preconditions to rename, share, trash and restore', async () => {
      const { artifacts } = await createOffice();
      await artifacts.save({ ref: target, file: file(3), ifMatch: { destination: null } });
      await expect(artifacts.rename({ ref: target, expectedRevision: 1, name: 'renamed.pdf' })).resolves.toMatchObject({
        revision: 2, name: 'renamed.pdf',
      });
      await expect(artifacts.setShared({ ref: target, expectedRevision: 1, shared: true })).rejects.toMatchObject({
        code: 'stale-revision',
      });
      await artifacts.setShared({ ref: target, expectedRevision: 2, shared: true });
      const trashed = await artifacts.setTrash({ ref: target, expectedRevision: 3, trashed: true });
      expect(trashed).toMatchObject({ revision: 4, shared: true, trashed: true });
      await expect(artifacts.list({})).resolves.toEqual({ items: [] });
      await expect(artifacts.read(target)).rejects.toMatchObject({ code: 'trashed' });
      await expect(artifacts.save({ ref: target, file: file(7), ifMatch: { destination: 4 } })).rejects.toMatchObject({
        code: 'trashed',
      });
      await artifacts.setTrash({ ref: target, expectedRevision: 4, trashed: false });
      await expect(artifacts.list({})).resolves.toEqual({ items: [{ ...trashed, revision: 5, trashed: false }] });
      await expect(artifacts.read(target)).resolves.toEqual(Uint8Array.of(3));
    });
  });
}
