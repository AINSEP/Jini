import { describe, expect, it } from 'vitest';
import { createMemoryBlobStore, createMemoryFileDelivery } from '../src/testing.js';

describe('blob storage and host delivery', () => {
  it('stages a snapshot, publishes once and keeps published bytes after discard', async () => {
    const blobs = createMemoryBlobStore();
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
    const blobs = createMemoryBlobStore();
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

  it('captures deliveries independently with owned bytes and supports cancellation', async () => {
    const delivery = createMemoryFileDelivery();
    const file = { name: 'office.pdf', mimeType: 'application/pdf', bytes: Uint8Array.of(2) };
    await expect(delivery.download(file, AbortSignal.abort())).rejects.toMatchObject({
      code: 'cancelled', message: 'Office file delivery was cancelled.',
    });
    expect(delivery.downloads).toEqual([]);
    await delivery.download(file);
    file.bytes[0] = 9;
    expect(delivery.downloads).toEqual([{ ...file, bytes: Uint8Array.of(2) }]);
  });
});
