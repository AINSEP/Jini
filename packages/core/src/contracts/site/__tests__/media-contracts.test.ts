import { expect, it } from 'vitest';
import { MEDIA_UPLOAD_TOO_LARGE } from '../cms-media.js';
import { MEDIA_MAX_UPLOAD_BYTES } from '../media-upload-limits.js';

it('keeps the oversized-upload refusal code stable on the wire', () => {
  expect(MEDIA_UPLOAD_TOO_LARGE).toBe('MEDIA_UPLOAD_TOO_LARGE');
});

it('publishes the ordinary file ceiling as exactly 50 MiB in bytes', () => {
  expect(MEDIA_MAX_UPLOAD_BYTES).toBe(52_428_800);
});
