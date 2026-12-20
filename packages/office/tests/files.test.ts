import { describe, expect, it } from 'vitest';
import { createMemoryBlobStore, createMemoryFileDelivery, testOfficeBlobStoreConformance } from '../src/testing.js';

testOfficeBlobStoreConformance({ describe, expect, it }, createMemoryBlobStore);

describe('host delivery', () => {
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
