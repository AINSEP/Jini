import { expect, it } from 'vitest';
import { createAssetCrawl, readAssetData } from '../asset-crawl.js';

it('preserves bytes without a content type and returns an empty buffer for bodyless JSON', async () => {
  const state = createAssetCrawl({});
  expect(await readAssetData({ response: new Response(Uint8Array.of(0, 255, 17)), state })).toEqual(Buffer.from([0, 255, 17]));
  expect(await readAssetData({ response: new Response(null, { headers: { 'content-type': 'application/json' } }), state })).toEqual(Buffer.alloc(0));
  expect(state.jsonBytes).toBe(0);
});

it('preserves the JSON size refusal if cancelling the oversized response also fails', async () => {
  const state = createAssetCrawl({});
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({
    start: controller => { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); },
    cancel: () => { cancelled++; throw new Error('cancel transport failed'); },
  });
  await expect(readAssetData({ response: new Response(body, { headers: { 'content-type': 'application/json' } }), state }))
    .rejects.toThrow('JSON asset exceeds the 1048576 byte limit.');
  expect(cancelled).toBe(1);
  expect(state.jsonBytes).toBe(1048577);
  expect(body.locked).toBe(false);
});
