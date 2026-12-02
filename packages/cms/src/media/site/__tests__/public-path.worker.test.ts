import { expect, test, vi } from 'vitest';
import { mediaPublicPath } from '../public-path.js';

// Public URL construction must not pull media import/fetch dependencies into worker bundles.
vi.mock('../../import/index.js', () => { throw new Error('worker loaded the media import barrel'); });

test.each([
  ['text/vtt', 'vtt'], ['video/mp4', 'mp4'], ['image/jpeg', 'jpg'], ['application/unknown', 'bin'],
])('worker URLs retain the canonical extension for %s', (contentType, extension) => {
  expect(mediaPublicPath({ key: 'hero one', variant: { kind: 'original', contentType } }))
    .toBe(`/m/hero%20one/original.${extension}`);
});
