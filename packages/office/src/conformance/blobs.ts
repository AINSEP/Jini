import type { OfficeBlobStore } from '../storage.js';
import type { OfficeConformanceRunner } from './runner.js';

export function testOfficeBlobStoreConformance(
  { describe, expect, it }: OfficeConformanceRunner,
  createBlobStore: () => OfficeBlobStore | Promise<OfficeBlobStore>,
): void {
  describe('blob storage', () => {
    it('stages a snapshot, publishes once and keeps published bytes after discard', async () => {
      const blobs = await createBlobStore();
      const input = Uint8Array.of(4);
      const staged = await blobs.stage(input);
      input[0] = 9;
      const ref = await blobs.publish(staged);
      await expect(blobs.publish(staged)).resolves.toBe(ref);
      const result = await blobs.read(ref);
      expect(result).toEqual(Uint8Array.of(4));
      result[0] = 0;
      await blobs.discard(staged);
      await expect(blobs.read(ref)).resolves.toEqual(Uint8Array.of(4));
    });

    it('discards unpublished bytes and leaves an aborted stage uncommitted', async () => {
      const blobs = await createBlobStore();
      const staged = await blobs.stage(Uint8Array.of(7));
      await blobs.discard(staged);
      await blobs.discard(staged);
      await expect(blobs.publish(staged)).rejects.toMatchObject({
        code: 'not-found',
        message: `Staged Office blob "${staged}" was not found.`,
      });
      await expect(blobs.stage(new Uint8Array(), AbortSignal.abort())).rejects.toMatchObject({
        code: 'cancelled', message: 'Office blob staging was cancelled.',
      });
    });
  });
}
