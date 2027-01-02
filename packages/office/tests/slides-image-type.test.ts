import { expect, it } from 'vitest';
import { createSlideDocuments } from '../src/slides/html.js';
import { slideContent, type SlideDeck } from '../src/slides/schema.js';

const reference = 'LIB:00000000-0000-4000-8000-000000000001';

// REGRESSION: everything that was not a PNG was labelled JPEG.
it.each([
  ['image/png', '\x89PNG\r\n\x1a\n'], ['image/jpeg', '\xff\xd8\xff\xe0'], ['image/gif', 'GIF89a'], ['image/webp', 'RIFF\x04\0\0\0WEBP'],
  ['image/avif', '\0\0\0\x14ftypavif\0\0\0\0mif1'], ['image/jpeg', 'not a known image'],
])('labels a slide picture as %s', async (mime, bytes) => {
  const documents = createSlideDocuments({
    compileCss: async () => '', assets: { chart: async () => ({ series: '', points: [] }), image: async () => new Uint8Array(Buffer.from(bytes, 'latin1')) },
  });
  const content = slideContent.parse({ layout: 'image', title: 'Photo', notes: '', image: { reference, alt: '' } });
  const deck: SlideDeck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper', canUndo: false, slides: [{ id: 'slide', content }] };
  expect(await documents(deck, 0)).toContain(`data:${mime};base64,${Buffer.from(bytes, 'latin1').toString('base64')}`);
});
